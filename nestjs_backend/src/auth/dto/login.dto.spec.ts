import { validate } from 'class-validator';
import { LoginDto } from './login.dto';

describe('LoginDto', () => {
  const validateLogin = async (input: Partial<LoginDto>) => {
    const dto = Object.assign(new LoginDto(), input);
    return validate(dto);
  };

  it.each([
    { email: 'user@example.com', password: 'password' },
    { email: 'EMP-001', password: 'password' },
    { employeeId: 'EMP-001', password: 'password' },
  ])('accepts a login with one identifier', async (input) => {
    await expect(validateLogin(input)).resolves.toEqual([]);
  });

  it('rejects a login without an identifier', async () => {
    const errors = await validateLogin({ password: 'password' });

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'password',
          constraints: expect.objectContaining({
            exactlyOneLoginIdentifier: expect.any(String),
          }),
        }),
      ]),
    );
  });

  it('rejects a login with both identifier fields', async () => {
    const errors = await validateLogin({
      email: 'user@example.com',
      employeeId: 'EMP-001',
      password: 'password',
    });

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'password',
          constraints: expect.objectContaining({
            exactlyOneLoginIdentifier: expect.any(String),
          }),
        }),
      ]),
    );
  });
});
