import { Test, TestingModule } from '@nestjs/testing';
import { UsersService } from '../users.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Account, Role, User } from 'src/database/models';

describe('UsersService', () => {
  let service: UsersService;
  const users = { findOne: jest.fn(), merge: jest.fn(), save: jest.fn() };
  const roles = { findOne: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: users },
        { provide: getRepositoryToken(Account), useValue: {} },
        { provide: getRepositoryToken(Role), useValue: roles },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // The app sends its zone on every open. Saving the whole row it had read
  // could put back the hour that another save had just changed.
  it('writes only the fields that were sent', async () => {
    const role = { id: 1, name: 'User', permissions: [] };
    users.findOne.mockResolvedValue({
      id: 7,
      timezone: 'UTC',
      checkInHour: 20,
      role,
    });
    users.merge.mockImplementation(Object.assign);
    users.save.mockImplementation(async (row) => row);
    roles.findOne.mockResolvedValue(role);

    const saved = await service.updateProfile('sub', {
      timezone: 'Asia/Karachi',
    });

    expect(users.save).toHaveBeenCalledWith({
      id: 7,
      timezone: 'Asia/Karachi',
    });
    expect(saved).toMatchObject({ timezone: 'Asia/Karachi', checkInHour: 20 });
  });
});
