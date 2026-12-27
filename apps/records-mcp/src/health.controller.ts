import { Controller, Get } from '@nestjs/common';

@Controller()
export class HealthController {
  @Get('healthz')
  health(): { status: 'ok'; component: 'records-mcp' } {
    return { status: 'ok', component: 'records-mcp' };
  }
}
