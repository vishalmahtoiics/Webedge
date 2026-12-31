import { useState, type FormEvent } from 'react';
import { signIn } from './api';
import { Orb } from './orb';

export function SignIn({ done }: { done: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    const result = await signIn(String(form.get('email')).trim(), String(form.get('password')));
    setPending(false);
    if (result.ok) return done();
    setProblem(result.message);
  };

  return (
    <main className="v-signin">
      <Orb mood="idle" className="v-orb" />
      <h1>Sign in to talk</h1>
      <p>Use your WebEdge panel account. This browser will show up in the panel with your other devices.</p>
      {problem ? <p role="alert" className="v-error">{problem}</p> : null}
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor="email">Email address</label>
        <input id="email" name="email" type="email" autoComplete="username" required />
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        <button className="v-button" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <a href="/">About the assistant</a>
    </main>
  );
}
