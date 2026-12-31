#!/bin/bash
# Realm `cohort` (ADR-010 §1), applied to a live Keycloak over its admin API.
#
# Identical in every deployment of this chart version and attested in full:
# every per-deployment value — the administrator's password, the client secret,
# the board URL, the first officer and the test users — arrives as environment from the
# bootstrap Secret. Nothing here is a credential.
#
# Idempotent. Each step is "make it so unless it already is", so a re-run on a
# bootstrapped realm changes nothing, and a run on a database the VM's reboot
# wiped (README, Durability) brings back the realm, its roles, its client, its
# browser flow and the first officer — not the people the officer added since.
#
# curl, not kcadm.sh: each kcadm call starts a JVM, which at this Job's 100m of
# CPU is seconds per call. The image has no jq, so ids are read out of the JSON
# by splitting it on `{` and taking the `id` off the object that matches — the
# analyst chart's technique, for the same reason.
set -u

SRV="${KEYCLOAK_URL:?KEYCLOAK_URL is not set}"
REALM=cohort
CLIENT_ID=cohort-console
FLOW=cohort-browser
OTP_SUBFLOW="$FLOW Browser - Conditional OTP"

for v in KC_ADMIN_PASSWORD CLIENT_SECRET OFFICER_USERNAME OFFICER_EMAIL OFFICER_PASSWORD; do
  if [ -z "${!v:-}" ]; then echo "$v is empty — the bootstrap Secret is incomplete"; exit 1; fi
done

urlencode() { local s="$1"; s="${s// /%20}"; printf '%s' "$s"; }
# A JSON string body: backslashes and double quotes escaped. Every value a person typed goes
# through it — the username and the e-mail as much as the password.
json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

echo "== waiting for keycloak =="
for _ in $(seq 1 120); do
  curl -sf -o /dev/null "$SRV/realms/master" && break
  sleep 5
done
curl -sf -o /dev/null "$SRV/realms/master" || { echo "keycloak did not answer in ten minutes"; exit 1; }

# A fresh token for every call: the master realm's admin tokens live 60 s and a
# slow run outlives one.
token() {
  curl -s -X POST "$SRV/realms/master/protocol/openid-connect/token" \
    -d grant_type=password -d client_id=admin-cli -d username=admin \
    --data-urlencode password="$KC_ADMIN_PASSWORD" \
    | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p'
}
api() {
  local t
  t=$(token)
  if [ -z "$t" ]; then echo "could not sign in to the master realm as admin" >&2; return 1; fi
  curl -s -H "Authorization: Bearer $t" -H "Content-Type: application/json" "$@"
}
# The `id` of the first object in a JSON body whose text matches $1.
id_where() { tr '{' '\n' | grep -F -- "$1" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -1; }

[ -n "$(token)" ] || { echo "could not sign in to the master realm as admin"; exit 1; }
A="$SRV/admin/realms"

echo "== realm $REALM =="
CODE=$(api -o /dev/null -w '%{http_code}' "$A/$REALM")
if [ "$CODE" = "404" ]; then
  CODE=$(api -X POST "$A" --data-binary @/bootstrap/realm.json -o /tmp/realm.out -w '%{http_code}')
  echo "  create: $CODE"
  if [ "$CODE" != "201" ] && [ "$CODE" != "409" ]; then cat /tmp/realm.out; echo; exit 1; fi
elif [ "$CODE" = "200" ]; then
  echo "  exists"
  # Roles and the client from the same document, each skipped if present: what
  # this version declares exists after every run, and nothing an officer changed
  # is overwritten.
  CODE=$(api -X POST "$A/$REALM/partialImport" -o /tmp/partial.out -w '%{http_code}' \
    --data-binary "$(sed 's/^{/{"ifResourceExists":"SKIP",/' /bootstrap/realm.json)")
  echo "  partial import (skip existing): $CODE"
  [ "$CODE" = "200" ] || { cat /tmp/partial.out; echo; exit 1; }
else
  echo "  unexpected answer $CODE reading the realm"; exit 1
fi

echo "== client $CLIENT_ID =="
CID=$(api "$A/$REALM/clients?clientId=$CLIENT_ID" | id_where "\"clientId\":\"$CLIENT_ID\"")
[ -n "$CID" ] || { echo "  the client is missing after the import"; exit 1; }
# The per-deployment half of the client: its secret, and the board as its only
# redirect URI, web origin and post-logout redirect. Set on every run, because
# the realm document cannot carry them.
if [ -n "${BOARD_URL:-}" ]; then
  BODY=$(printf '{"secret":"%s","rootUrl":"%s","baseUrl":"%s","redirectUris":["%s/*"],"webOrigins":["%s"],"attributes":{"post.logout.redirect.uris":"%s/*","pkce.code.challenge.method":"S256"}}' \
    "$CLIENT_SECRET" "$BOARD_URL" "$BOARD_URL" "$BOARD_URL" "$BOARD_URL" "$BOARD_URL")
else
  BODY=$(printf '{"secret":"%s","redirectUris":[],"webOrigins":[]}' "$CLIENT_SECRET")
fi
CODE=$(api -X PUT "$A/$REALM/clients/$CID" -d "$BODY" -o /tmp/client.out -w '%{http_code}')
echo "  secret and redirect URIs: $CODE"
[ "$CODE" = "204" ] || { cat /tmp/client.out; echo; exit 1; }

echo "== browser flow: a second factor for every officer =="
# The built-in browser flow, copied, with its conditional OTP subflow's condition
# changed from "the user has configured OTP" to "the user holds `officer`". An
# officer without OTP is then sent to enrol it before the sign-in completes; an
# operator or a viewer is not asked. Built once: an officer who later changes
# the flow in the admin console keeps the change.
FLOWS=$(api "$A/$REALM/authentication/flows")
if ! printf '%s' "$FLOWS" | grep -qF "\"alias\":\"$FLOW\""; then
  CODE=$(api -X POST "$A/$REALM/authentication/flows/browser/copy" -d "{\"newName\":\"$FLOW\"}" -o /tmp/flow.out -w '%{http_code}')
  echo "  copy of browser: $CODE"
  [ "$CODE" = "201" ] || { cat /tmp/flow.out; echo; exit 1; }
  # Read from the OTP subflow itself, not from the whole flow: Keycloak 26's browser flow carries
  # a second `conditional-user-configured`, in its Organization subflow, and it comes first. The
  # first match over the whole flow deletes that one and leaves the OTP subflow asking for "holds
  # officer AND has OTP configured" — an officer without OTP is then never asked to enrol
  # (measured on kind, SUP-1378; #86 shipped it).
  EXECS=$(api "$A/$REALM/authentication/flows/$(urlencode "$OTP_SUBFLOW")/executions")
  CONFIGURED=$(printf '%s' "$EXECS" | id_where '"providerId":"conditional-user-configured"')
  [ -n "$CONFIGURED" ] || { echo "  the OTP subflow has no conditional-user-configured step: $EXECS"; exit 1; }
  CODE=$(api -X DELETE "$A/$REALM/authentication/executions/$CONFIGURED" -o /dev/null -w '%{http_code}')
  echo "  drop 'user configured' condition: $CODE"
  CODE=$(api -X POST "$A/$REALM/authentication/flows/$(urlencode "$OTP_SUBFLOW")/executions/execution" \
    -d '{"provider":"conditional-user-role"}' -o /tmp/exec.out -w '%{http_code}')
  echo "  add 'user role' condition: $CODE"
  [ "$CODE" = "201" ] || { cat /tmp/exec.out; echo; exit 1; }
  EXECS=$(api "$A/$REALM/authentication/flows/$(urlencode "$OTP_SUBFLOW")/executions")
  ROLE_EXEC=$(printf '%s' "$EXECS" | id_where '"providerId":"conditional-user-role"')
  [ -n "$ROLE_EXEC" ] || { echo "  the role condition was not added: $EXECS"; exit 1; }
  CODE=$(api -X PUT "$A/$REALM/authentication/flows/$(urlencode "$OTP_SUBFLOW")/executions" \
    -d "{\"id\":\"$ROLE_EXEC\",\"requirement\":\"REQUIRED\"}" -o /dev/null -w '%{http_code}')
  echo "  condition required: $CODE"
  # Ahead of the OTP form, so the subflow reads in the order it is decided.
  CODE=$(api -X POST "$A/$REALM/authentication/executions/$ROLE_EXEC/raise-priority" -o /tmp/raise.out -w '%{http_code}')
  echo "  condition ahead of the OTP form: $CODE"
  [ "$CODE" = "204" ] || { cat /tmp/raise.out; echo; exit 1; }
  CODE=$(api -X POST "$A/$REALM/authentication/executions/$ROLE_EXEC/config" \
    -d '{"alias":"cohort-officer-role","config":{"condUserRole":"officer","negate":"false"}}' \
    -o /tmp/cfg.out -w '%{http_code}')
  echo "  condition: role officer: $CODE"
  [ "$CODE" = "201" ] || { cat /tmp/cfg.out; echo; exit 1; }
  CODE=$(api -X PUT "$A/$REALM" -d "{\"browserFlow\":\"$FLOW\"}" -o /dev/null -w '%{http_code}')
  echo "  bound as the realm's browser flow: $CODE"
  [ "$CODE" = "204" ] || exit 1
else
  echo "  exists"
fi
# Checked on every run, built now or before: the OTP subflow decides on the role and on nothing
# else, and the Organization subflow keeps its own condition.
OTP_EXECS=$(api "$A/$REALM/authentication/flows/$(urlencode "$OTP_SUBFLOW")/executions")
if printf '%s' "$OTP_EXECS" | grep -qF '"providerId":"conditional-user-configured"' ||
   ! printf '%s' "$OTP_EXECS" | grep -qF '"providerId":"conditional-user-role"' ||
   ! printf '%s' "$OTP_EXECS" | grep -qF '"providerId":"auth-otp-form"'; then
  echo "  the OTP subflow is not 'holds officer → OTP form': $OTP_EXECS"; exit 1
fi
ORG_EXECS=$(api "$A/$REALM/authentication/flows/$FLOW/executions")
if [ "$(printf '%s' "$ORG_EXECS" | tr '{' '\n' | grep -cF '"providerId":"conditional-user-configured"')" != "1" ]; then
  echo "  the Organization subflow lost its condition: $ORG_EXECS"; exit 1
fi
echo "  checked: OTP on the officer role alone; Organization subflow intact"

echo "== first officer =="
OFFICER_ID=$(api "$A/$REALM/users?username=$OFFICER_USERNAME&exact=true" | id_where "\"username\":\"$OFFICER_USERNAME\"")
if [ -z "$OFFICER_ID" ]; then
  # Created with both required actions: the one-time password is replaced and
  # the second factor enrolled at the first sign-in, before anything else.
  BODY=$(printf '{"username":"%s","email":"%s","emailVerified":true,"enabled":true,"requiredActions":["UPDATE_PASSWORD","CONFIGURE_TOTP"],"credentials":[{"type":"password","value":"%s","temporary":true}]}' \
    "$(json_escape "$OFFICER_USERNAME")" "$(json_escape "$OFFICER_EMAIL")" "$(json_escape "$OFFICER_PASSWORD")")
  CODE=$(api -X POST "$A/$REALM/users" -d "$BODY" -o /tmp/user.out -w '%{http_code}')
  echo "  create: $CODE"
  [ "$CODE" = "201" ] || { cat /tmp/user.out; echo; exit 1; }
  OFFICER_ID=$(api "$A/$REALM/users?username=$OFFICER_USERNAME&exact=true" | id_where "\"username\":\"$OFFICER_USERNAME\"")
  [ -n "$OFFICER_ID" ] || { echo "  could not resolve the officer's id"; exit 1; }

  ROLE=$(api "$A/$REALM/roles/officer")
  CODE=$(api -X POST "$A/$REALM/users/$OFFICER_ID/role-mappings/realm" -d "[$ROLE]" -o /dev/null -w '%{http_code}')
  echo "  realm role officer: $CODE"
  [ "$CODE" = "204" ] || exit 1

  # And the realm's own administration: the officer is the one who adds the
  # organization's people and brokers its identity provider, in Keycloak's admin
  # console (ADR-010 item 1). Scoped to realm `cohort`; the master realm stays
  # the bootstrap administrator's, whose password only the Secret holds.
  RM=$(api "$A/$REALM/clients?clientId=realm-management" | id_where '"clientId":"realm-management"')
  ADMIN_ROLE=$(api "$A/$REALM/clients/$RM/roles/realm-admin")
  CODE=$(api -X POST "$A/$REALM/users/$OFFICER_ID/role-mappings/clients/$RM" -d "[$ADMIN_ROLE]" -o /dev/null -w '%{http_code}')
  echo "  realm-management realm-admin: $CODE"
  [ "$CODE" = "204" ] || exit 1
else
  # Left alone: the password was one-time and is the officer's now, and their
  # roles are the officers' to manage.
  echo "  exists, unchanged"
fi

echo "== test users =="
# One per role on a development deployment, `test-<role>`, holding that role and the password the
# deployment's secret outputs show — not one-time, so a test can sign in with it. Each run sets
# the password and the role again, so a reconfigure that changes them converges. `test-officer`
# meets the officer's second factor like any officer.
if [ -z "${TEST_USERS:-}" ]; then
  echo "  none"
fi
while IFS='|' read -r ROLE_NAME PASSWORD; do
  [ -n "$ROLE_NAME" ] || continue
  USERNAME="test-$ROLE_NAME"
  USER_ID=$(api "$A/$REALM/users?username=$USERNAME&exact=true" | id_where "\"username\":\"$USERNAME\"")
  if [ -z "$USER_ID" ]; then
    BODY=$(printf '{"username":"%s","email":"%s@cohort.invalid","emailVerified":true,"enabled":true,"firstName":"Test","lastName":"%s"}' \
      "$USERNAME" "$USERNAME" "$ROLE_NAME")
    CODE=$(api -X POST "$A/$REALM/users" -d "$BODY" -o /tmp/user.out -w '%{http_code}')
    echo "  $USERNAME create: $CODE"
    [ "$CODE" = "201" ] || { cat /tmp/user.out; echo; exit 1; }
    USER_ID=$(api "$A/$REALM/users?username=$USERNAME&exact=true" | id_where "\"username\":\"$USERNAME\"")
    [ -n "$USER_ID" ] || { echo "  could not resolve $USERNAME's id"; exit 1; }
  fi
  CODE=$(api -X PUT "$A/$REALM/users/$USER_ID/reset-password" \
    -d "$(printf '{"type":"password","value":"%s","temporary":false}' "$(json_escape "$PASSWORD")")" -o /tmp/pw.out -w '%{http_code}')
  echo "  $USERNAME password: $CODE"
  [ "$CODE" = "204" ] || { cat /tmp/pw.out; echo; exit 1; }
  ROLE=$(api "$A/$REALM/roles/$ROLE_NAME")
  CODE=$(api -X POST "$A/$REALM/users/$USER_ID/role-mappings/realm" -d "[$ROLE]" -o /dev/null -w '%{http_code}')
  echo "  $USERNAME role $ROLE_NAME: $CODE"
  [ "$CODE" = "204" ] || exit 1
done <<< "${TEST_USERS:-}"

echo "== done =="
