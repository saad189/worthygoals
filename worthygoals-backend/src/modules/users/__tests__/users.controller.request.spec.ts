/**
 * The first request-level spec in the backend.
 *
 * Every other suite here calls service methods against mocked repositories, so
 * none of them applies the global ValidationPipe — which is why `POST /users`
 * shipped with its @Body() typed `Partial<CreateUserDto>`. A Partial erases to
 * `Object` in the emitted `design:paramtypes`, the pipe skips any route whose
 * metatype is `Object`, and the body reached `userRepository.create(dto)`
 * whole. `{"isAdmin":true}` self-granted the Admin role (getRole reads
 * user.isAdmin); `{"id":42}` rebound another user's row to the attacker's
 * Cognito account; `{"tier":"paid"}` set the billing tier.
 *
 * These assertions only hold while the handler takes a concrete DTO class, so
 * this spec fails if anyone reintroduces a Partial or an untyped body.
 */
import { ValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
// createNestApplication require()s this lazily; loading it here keeps the cold
// load (seconds on a loaded machine) out of the timed beforeAll.
import '@nestjs/platform-express';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { JwtAuthGuard } from 'src/common/guards';
import { UsersController } from '../users.controller';
import { UsersService } from '../users.service';
import { GdprService } from '../gdpr.service';
import { AWSCognitoService } from '../../auth/aws-cognito.service';
import { NotificationsService } from '../../notifications/notifications.service';

const ATTACKER_SUB = 'cognito-sub-attacker';

const VALID_BODY = {
  email: 'user@example.com',
  firstName: 'John',
  lastName: 'Doe',
};

describe('Users (request level)', () => {
  let app: INestApplication;
  const createForAccount = jest.fn();
  const getUserByToken = jest.fn();
  const updateProfile = jest.fn();
  const scheduleSoon = jest.fn();

  // One app per file: the providers are stateless apart from the mocks above,
  // which are reset before every test.
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        {
          provide: UsersService,
          useValue: { createForAccount, updateProfile },
        },
        { provide: GdprService, useValue: {} },
        { provide: AWSCognitoService, useValue: { getUserByToken } },
        { provide: NotificationsService, useValue: { scheduleSoon } },
        // The real global pipe, from the same options object AppModule uses.
        {
          provide: APP_PIPE,
          useValue: new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS),
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          ctx.switchToHttp().getRequest().user = { sub: ATTACKER_SUB };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    createForAccount.mockReset().mockResolvedValue({ id: 1, ...VALID_BODY });
    updateProfile.mockReset().mockResolvedValue({ id: 1 });
    scheduleSoon.mockReset();
    getUserByToken.mockReset().mockResolvedValue({
      UserAttributes: [{ Name: 'email', Value: 'cognito@example.com' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a valid body and forwards only declared fields', async () => {
    await request(app.getHttpServer())
      .post('/users')
      .send(VALID_BODY)
      .expect(201);

    expect(createForAccount).toHaveBeenCalledWith({
      accountSub: ATTACKER_SUB,
      // The Cognito account's email, whatever the body claimed.
      email: 'cognito@example.com',
      dto: VALID_BODY,
    });
  });

  it.each([
    ['a privilege column', { isAdmin: true }],
    ['a primary key', { id: 42 }],
    ['a billing column', { tier: 'paid' }],
    ['an undeclared column', { role: 'admin' }],
  ])(
    'rejects %s with 400 and never reaches the service',
    async (_label, injected) => {
      await request(app.getHttpServer())
        .post('/users')
        .send({ ...VALID_BODY, ...injected })
        .expect(400);

      expect(createForAccount).not.toHaveBeenCalled();
    },
  );

  it('rejects a malformed email', async () => {
    await request(app.getHttpServer())
      .post('/users')
      .send({ ...VALID_BODY, email: 'not-an-email' })
      .expect(400);

    expect(createForAccount).not.toHaveBeenCalled();
  });

  it('rejects a tone outside the allowed set', async () => {
    await request(app.getHttpServer())
      .post('/users')
      .send({ ...VALID_BODY, tone: 'shouty' })
      .expect(400);

    expect(createForAccount).not.toHaveBeenCalled();
  });

  describe('checkInHour', () => {
    const put = (body: object) =>
      request(app.getHttpServer()).put('/users/profile').send(body);

    it.each([17, 22])('saves %s and queues the new time', async (hour) => {
      await put({ checkInHour: hour }).expect(200);
      expect(updateProfile).toHaveBeenCalledWith(ATTACKER_SUB, {
        checkInHour: hour,
      });
      expect(scheduleSoon).toHaveBeenCalledWith(1);
    });

    // Null passes IsOptional and would be a 500 on the NOT NULL column.
    it.each([16, 23, 19.5, '19', null])('rejects %p', async (hour) => {
      await put({ checkInHour: hour }).expect(400);
      expect(updateProfile).not.toHaveBeenCalled();
    });

    it('leaves the queue alone for other fields', async () => {
      await put({ firstName: 'Jo' }).expect(200);
      expect(scheduleSoon).not.toHaveBeenCalled();
    });
  });
});
