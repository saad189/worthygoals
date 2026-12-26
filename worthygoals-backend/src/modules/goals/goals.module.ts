import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Goal, Task } from 'src/database/models';
import { AiModule } from 'src/core/ai/ai.module';
import { SafetyModule } from 'src/core/safety/safety.module';
import { UsersModule } from '../users/users.module';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Goal, Task]),
    UsersModule,
    AiModule,
    SafetyModule,
  ],
  controllers: [GoalsController],
  providers: [GoalsService],
  exports: [GoalsService],
})
export class GoalsModule {}
