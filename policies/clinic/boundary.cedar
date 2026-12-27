// Boundary of clinic, approved by its privacy officer.
//
// The exchange request is the Cedar request *context*; the entities are the
// slow-changing facts this organization holds about itself and its approved
// peers. Only a genuine Deny here is DECLINED — a pre-check or an engine failure
// is an ERROR and never reaches a screen as a privacy decision (ADR-003 item 4).
//
// Every policy carries an @summary("…") annotation: the officer's own reading of
// the rule, which is the line the dashboard renders (SUP-1249). It is part of the
// Cedar AST, so it travels under the same meaning hash as the rule it describes.

@id("clinic-aggregates")
@summary("Release aggregates and ranges when the sample is at least 10 people, and only over the agreed attribute classes.")
permit (
  principal,
  action == Cohort::Action::"Exchange",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "aggregate" || context.outputKind == "range"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-no-raw-records")
@summary("Never release a raw record.")
forbid (principal, action, resource) when { context.rawRecords };

@id("clinic-no-free-text")
@summary("Never release free text.")
forbid (principal, action, resource) when { context.freeText };

// The passport scope, as policy. Present in every organization's set, so that
// "the engine returned no matching permit" is true of the counter-proposal leg
// too and `verify` can replay it (ADR-003 item 5).

@id("within-passport-ceiling")
@summary("Never act above the maximum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize > context.passportKMax };

@id("within-passport-floor")
@summary("Never act below the minimum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize < context.passportKMin };
