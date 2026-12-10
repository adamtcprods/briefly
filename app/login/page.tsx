import type { Metadata } from 'next';
import { Suspense } from 'react';
import LoginWithSearchParams, { LoginView } from '@/components/login-view';

export const metadata: Metadata = {
  title: 'Sign in | Briefly',
};

export default function Login() {
  return (
    <Suspense fallback={<LoginView/>}>
      <LoginWithSearchParams/>
    </Suspense>
  );
}
