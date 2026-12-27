import { Controller, Get } from '@nestjs/common';

@Controller()
export class HealthController {
  @Get('healthz')
  health(): { status: 'ok'; component: 'node' } {
    return { status: 'ok', component: 'node' };
  }
}
