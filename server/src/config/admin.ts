/*
 * The platform owners: the only accounts the admin backend exists for.
 *
 * Server-side only. It used to live in the shared package, which put the
 * owner's address and the admin console's existence into every visitor's
 * JavaScript. The client now learns it is the owner from the server (the
 * billing summary says so for this account alone) and nobody else is told
 * anything.
 */
/** The only two accounts that may ever be owners (Boss's rule, Oct 2026). */
const OWNERS: readonly string[] = ['steven@usesincerely.com', 'affivault@gmail.com'];

/*
 * ADMIN_EMAILS on the server can narrow the list (say, to take one owner out
 * for a while) but never widen it: an address outside OWNERS is ignored, so
 * a mistyped or tampered env var cannot hand the backend to anyone else.
 */
const fromEnv = (process.env.ADMIN_EMAILS || '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter((e) => OWNERS.includes(e));

export const ADMIN_EMAILS: readonly string[] = fromEnv.length ? fromEnv : OWNERS;

export function isOwnerEmail(email: string | null | undefined): boolean {
  const clean = (email || '').trim().toLowerCase();
  return !!clean && ADMIN_EMAILS.includes(clean);
}
