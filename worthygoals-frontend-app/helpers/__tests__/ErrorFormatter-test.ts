import { formatErrorMessage } from '../ErrorFormatter';

it.each([
  ['a crash in our own words', { response: { status: 500, data: { message: 'Internal Server Error' } } }, 'Something went wrong. Try again.'],
  ['a refusal in the words of the server', { response: { status: 404, data: { message: 'Mentor not found' } } }, 'Mentor not found'],
  ['no connection', { message: "Couldn't reach the server. Check your connection." }, "Couldn't reach the server. Check your connection."],
])('says %s', (_label, error, said) => {
  expect(formatErrorMessage(error)).toBe(said);
});
