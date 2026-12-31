'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { continueAsStaff, signIn, type SignInState } from '@/app/vasu/talk/actions';
import { Orb } from './orb';

export function SignIn({ staff }: { staff: boolean }) {
  const [state, submit, pending] = useActionState<SignInState, FormData>(signIn, {});
  const [staffState, continueNow, continuing] = useActionState<SignInState>(continueAsStaff, {});
  const error = state.error ?? staffState.error;

  return (
    <main className="v-signin">
      <Orb mood="idle" className="v-orb" />
      <h1>Sign in to talk</h1>
      <p>Use your WebEdge panel account. This browser will show up in the panel with your other devices.</p>
      {error ? <p role="alert" className="v-error">{error}</p> : null}
      {staff ? (
        <form action={continueNow}>
          <button className="v-button" disabled={continuing}>{continuing ? 'Connecting…' : 'Continue with your panel sign-in'}</button>
        </form>
      ) : (
        <form action={submit}>
          <label htmlFor="email">Email address</label>
          <input id="email" name="email" type="email" autoComplete="username" required defaultValue={state.email} />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
          <button className="v-button" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
        </form>
      )}
      <Link href="/vasu">About the assistant</Link>
    </main>
  );
}
