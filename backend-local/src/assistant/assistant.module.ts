import { Module } from '@nestjs/common';
import { SkillsModule } from '../skills/skills.module';
import { AgentModule } from '../agent/agent.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { ResearchModule } from '../research/research.module';
import { InterestProfileModule } from '../profile/interest-profile.service';
import { AssistantService } from './assistant.service';
import { AssistantController } from './assistant.controller';
import { InternalAiController } from './internal.controller';
import { RevisionService } from './revision.service';

@Module({
  imports: [SkillsModule, AgentModule, CapabilitiesModule, ResearchModule, InterestProfileModule],
  controllers: [AssistantController, InternalAiController],
  providers: [AssistantService, RevisionService],
  exports: [AssistantService],
})
export class AssistantModule {}
