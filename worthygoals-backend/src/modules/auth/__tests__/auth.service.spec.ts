import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  NotAuthorizedException,
  UserNotConfirmedException,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider';
import { AuthService } from '../auth.service';
import { AWSCognitoService } from '../aws-cognito.service';

describe('AuthService', () => {
  let service: AuthService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [AuthService, { provide: AWSCognitoService, useValue: {} }],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});

// The Cognito service is real and only its client is faked: what matters is
// that the error is still recognisable after that service has wrapped it.
describe('AuthService.loginUser failures', () => {
  const answerTo = async (
    Failure: new (options: any) => Error,
    message: string,
  ) => {
    const cognito = new AWSCognitoService({
      getOrThrow: (key: string) => key,
      get: () => undefined,
    } as unknown as ConfigService);
    (cognito as any).cognitoClient = {
      send: () =>
        Promise.reject(
          new Failure({ message, $metadata: { httpStatusCode: 400 } }),
        ),
    };
    const error = await new AuthService(cognito)
      .loginUser({ email: 'a@example.com', password: 'pw' })
      .catch((e) => e);
    return error.getResponse();
  };

  it('says when the account was never confirmed', async () => {
    await expect(
      answerTo(UserNotConfirmedException, 'User is not confirmed.'),
    ).resolves.toMatchObject({
      statusCode: 400,
      message: 'User is not confirmed.',
    });
  });

  it('answers an unknown address and a wrong password alike', async () => {
    const unknown = await answerTo(UserNotFoundException, 'No such user.');
    const wrong = await answerTo(NotAuthorizedException, 'Wrong password.');
    expect(unknown).toMatchObject({
      statusCode: 401,
      message: 'Incorrect email or password',
    });
    expect(wrong).toEqual(unknown);
  });
});
