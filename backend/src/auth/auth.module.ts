import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { DeviceTokenService } from './device-token.service';
import { ActivityService } from '../activity/activity.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, TokenService, DeviceTokenService, ActivityService],
  exports: [AuthService, TokenService, DeviceTokenService, ActivityService],
})
export class AuthModule {}
