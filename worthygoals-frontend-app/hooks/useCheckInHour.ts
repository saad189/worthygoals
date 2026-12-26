import { useMutation, useQueryClient } from '@tanstack/react-query';
import userService from '@/services/UserService';
import { setUserInStorage } from '@/helpers';
import { UserModel } from '@/models';
import { useProfile } from './useProfile';
import { useToast } from './useToastNotification';

/** The hour of this person's evening push (null until known) and how to move it. */
export function useCheckInHour() {
  const queryClient = useQueryClient();
  const { user } = useProfile();
  const { showErrorMessage } = useToast();

  const { mutate, isPending, variables } = useMutation({
    mutationFn: (hour: number) => userService.updateCheckInHour(hour),
    // One at a time, so the last hour picked is the last one saved.
    scope: { id: 'check-in-hour' },
    onSuccess: async (saved) => {
      // The answer can land after a sign-out: it is not the next person's.
      const current = queryClient.getQueryData<UserModel | null>(['profile']);
      if (current?.id !== saved.id) return;
      // A read that left before the save would bring the old hour back.
      await queryClient.cancelQueries({ queryKey: ['profile'] });
      queryClient.setQueryData(['profile'], saved);
      // What an offline restart opens on.
      await setUserInStorage(saved).catch(() => undefined);
    },
    onError: () => {
      showErrorMessage("Couldn't save the time. Try again.");
      // A request that timed out may have been saved all the same.
      queryClient.invalidateQueries({ queryKey: ['profile'] });
    },
  });

  return {
    // Read from the request while it is out, never written to the profile
    // first: a failure shows the saved hour again with nothing to undo.
    hour: (isPending ? variables : user?.checkInHour) ?? null,
    save: (hour: number) => mutate(hour),
  };
}
