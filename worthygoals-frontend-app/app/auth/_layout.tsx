import { ROUTE_NAMES } from "@/constants";
import { useSlide } from '@/hooks/useMotion';
import { useAuth } from "@/hooks";
import { Stack } from "expo-router";
import { useEffect } from "react";

export default function AuthLayout() {
  const slide = useSlide();
  const { checkAuth } = useAuth();
  useEffect(() => {
    checkAuth().catch((e) => {
      console.error("Auth check failed:", e?.message || e);
    });
  }, []);

  return (
    <Stack>
      <Stack.Screen
        name={ROUTE_NAMES.AUTH.START_AUTH}
        options={{
          headerShown: false,
          animationTypeForReplace: "push",
          animation: slide('slide_from_bottom'),
        }}
      />

      <Stack.Screen
        name={ROUTE_NAMES.AUTH.LOGIN}
        options={{
          // Hidden here, but it labels the back button of the next screen.
          title: "Sign in",
          headerShown: false,
          animationTypeForReplace: "push",
          animation: slide('slide_from_left'),
        }}
      />
      <Stack.Screen
        name={ROUTE_NAMES.AUTH.REGISTER}
        options={{
          title: "Create account",
          headerShown: false,
          animationTypeForReplace: "push",
          animation: slide('slide_from_right'),
        }}
      />
      <Stack.Screen
        name={ROUTE_NAMES.AUTH.RESET_PASSWORD}
        options={{
          headerShown: true,
          title: "Reset Password",
          animationTypeForReplace: "push",
          animation: slide('slide_from_bottom'),
        }}
      />

      <Stack.Screen
        name={ROUTE_NAMES.AUTH.VERIFY_EMAIL_SCREEN}
        options={{
          title: "Verify Email",
          headerShown: true,
          animationTypeForReplace: "push",
          animation: slide('slide_from_right'),
        }}
      />

      <Stack.Screen
        name={ROUTE_NAMES.AUTH.NEW_PASSWORD_SCREEN}
        options={{
          title: "Create New Password",
          headerShown: true,
          animationTypeForReplace: "push",
          animation: slide('slide_from_right'),
        }}
      />
    </Stack>
  );
}
