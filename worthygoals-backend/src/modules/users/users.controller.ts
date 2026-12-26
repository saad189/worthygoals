import { AuthenticatedRequest } from 'src/common/interfaces';
import {
  Controller,
  Get,
  Post,
  Body,
  Put,
  Delete,
  HttpCode,
  Request,
  HttpStatus,
  NotFoundException,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UsersService } from './users.service';
import { GdprService } from './gdpr.service';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ResponseUserDto } from './dto/response-user.dto';
import { JwtAuthGuard } from 'src/common/guards';
import { AWSCognitoService } from '../auth/aws-cognito.service';
import { NotificationsService } from '../notifications/notifications.service';

@ApiTags('User')
@Controller('users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly gdprService: GdprService,
    private readonly cognito: AWSCognitoService,
    private readonly moduleRef: ModuleRef,
  ) {}

  @Get('profile')
  getProfile(@Request() req: AuthenticatedRequest): Promise<ResponseUserDto> {
    if (!req.user) throw new NotFoundException('User not Logged In');
    return this.usersService.getUserProfile(req.user.sub);
  }

  @Put('profile')
  @ApiOperation({ summary: 'Update the authenticated user profile' })
  async updateProfile(
    @Request() req: AuthenticatedRequest,
    @Body() updateUserDto: UpdateUserDto,
  ): Promise<ResponseUserDto> {
    if (!req.user) throw new NotFoundException('User not Logged In');
    const user = await this.usersService.updateProfile(
      req.user.sub,
      updateUserDto,
    );
    // Both decide when the next push goes out. Looked up, not injected:
    // NotificationsModule imports this module, so importing it is a cycle.
    if (updateUserDto.checkInHour || updateUserDto.timezone) {
      this.moduleRef
        .get(NotificationsService, { strict: false })
        .scheduleSoon(user.id);
    }
    return user;
  }

  @Post('me/data-export')
  @ApiOperation({ summary: 'GDPR: export all data for the authenticated user' })
  async exportMyData(
    @Request() req: AuthenticatedRequest,
  ): Promise<Record<string, unknown>> {
    if (!req.user) throw new NotFoundException('User not Logged In');
    return this.gdprService.exportData(req.user.sub);
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'GDPR: permanently delete the authenticated user account and all associated data',
  })
  async deleteMyAccount(@Request() req: AuthenticatedRequest): Promise<void> {
    if (!req.user) throw new NotFoundException('User not Logged In');
    await this.gdprService.deleteAccount(req.user.sub);
  }

  @Post()
  @ApiOperation({ summary: 'Create the profile for the authenticated account' })
  async create(
    @Request() req: AuthenticatedRequest,
    @Body() createUserDto: CreateUserDto,
  ) {
    // The email comes from Cognito, never the body: a body email let anyone
    // claim another person's address before they signed up, locking them out
    // with a permanent 409. GetUser also rejects the token of an account that
    // was deleted, which otherwise could re-create its profile for an hour.
    const token = req.headers.authorization?.slice('Bearer '.length) ?? '';
    const cognitoUser = await this.cognito.getUserByToken(token);
    const email = cognitoUser.UserAttributes?.find(
      (a) => a.Name === 'email',
    )?.Value;
    return this.usersService.createForAccount({
      accountSub: req.user.sub,
      email: email ?? '',
      dto: createUserDto,
    });
  }
}
