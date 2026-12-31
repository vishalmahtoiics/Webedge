import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProvidersModule } from '../providers/providers.module';
import { AdminAssistantController } from './admin-assistant.controller';
import { AssistantController } from './assistant.controller';
import { AssistantConversationsService } from './conversations.service';
import { AssistantDevicesService } from './devices.service';
import { ASSISTANT_ENDPOINTS, DEFAULT_ENDPOINTS } from './endpoints';
import { AssistantHub } from './live/hub';
import { AssistantLiveGateway } from './live/live.gateway';
import { AssistantNearbyService } from './nearby.service';
import { AssistantSettingsService } from './settings.service';
import { SpeechService } from './speech/speech.service';
import { AssistantTurnService } from './turn.service';
import { AssistantUsageService } from './usage.service';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [AssistantController, AdminAssistantController],
  providers: [
    { provide: ASSISTANT_ENDPOINTS, useValue: DEFAULT_ENDPOINTS },
    AssistantHub,
    AssistantSettingsService,
    AssistantDevicesService,
    AssistantConversationsService,
    AssistantUsageService,
    AssistantTurnService,
    AssistantNearbyService,
    AssistantLiveGateway,
    SpeechService,
  ],
})
export class AssistantModule {}
