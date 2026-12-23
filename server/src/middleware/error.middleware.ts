import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import crypto from 'crypto';
import { isOwnerEmail } from '../config/admin.js';

/*
 * "Run migration 077 in the Supabase SQL editor" is an instruction for the
 * people who run Sincerely, not for the people who use it: a customer can
 * do nothing with it, and it reads as though they broke something. The
 * owners still get the exact wording; everyone else gets what it means for
 * them, and the detail goes to the log.
 */
const SETUP_WORDING = /migration|supabase|sql editor|database update|\.sql\b/i;
export const NOT_SWITCHED_ON = 'This part of Sincerely is still being switched on for your account. Please try again a little later.';

/** What a person may be shown, given who they are. */
export function forAudience(message: string, email: string | null | undefined): string {
  if (!SETUP_WORDING.test(message) || isOwnerEmail(email)) return message;
  console.warn(`[setup] shown as "not switched on" to a customer: ${message}`);
  return NOT_SWITCHED_ON;
}

/*
 * A 500 AppError is mostly `new AppError(error.message, 500)` around a
 * Supabase or library failure, so its text is whatever Postgres or Node said:
 * "duplicate key value violates unique constraint", "invalid input syntax for
 * type uuid", "fetch failed". That is noise to a customer and leaks schema
 * names. Hand-written 500 sentences are kept; text that reads like an engine
 * error is swapped for the generic sentence plus a reference.
 */
const RAW_ENGINE_TEXT = /violates|constraint|syntax for type|invalid input|duplicate key|relation "|column "|null value in|permission denied|PGRST|JWT|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|socket hang up|TypeError|ReferenceError|Cannot read propert|undefined is not|is not a function|Unexpected token|Unsupported state|decrypt|schema cache/i;

/** The first field problem from a Zod failure, as one readable line. */
export function firstFieldProblem(fieldErrors: Record<string, string[] | undefined>, formErrors: string[] = []): string {
  for (const [field, msgs] of Object.entries(fieldErrors)) {
    const msg = msgs?.[0];
    if (msg) return `Please check ${field.replace(/_/g, ' ')}: ${msg.charAt(0).toLowerCase()}${msg.slice(1)}`;
  }
  if (formErrors[0]) return formErrors[0];
  return 'Some of those details are not valid.';
}

export class AppError extends Error {
  statusCode: number;
  code?: string;
  /**
   * Structured detail that belongs to the failure itself.
   *
   * A refused launch is the case that wanted this: "you cannot send yet" is
   * useless without the list of reasons, and making the client fetch that
   * list separately means it can disagree with the one the server actually
   * decided on. Merged into the response body, so nothing here may use the
   * keys `error` or `code`.
   */
  details?: Record<string, unknown>;

  constructor(message: string, statusCode: number, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.name = 'AppError';
  }
}

export function errorMiddleware(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    // Expected failures (404s, validation, plan limits) are part of normal
    // traffic; only the server-side ones are worth a stack trace in the log.
    const email = (req as { userEmail?: string }).userEmail;
    if (err.statusCode >= 500 && !err.code && RAW_ENGINE_TEXT.test(err.message) && !isOwnerEmail(email)) {
      const ref = crypto.randomUUID().slice(0, 8);
      console.error(`Error [ref:${ref}]:`, err);
      res.status(err.statusCode).json({ error: 'Something went wrong on our side.', ref, ...(err.details || {}) });
      return;
    }
    if (err.statusCode >= 500) console.error('Error:', err);
    res.status(err.statusCode).json({
      error: forAudience(err.message, email),
      ...(err.code ? { code: err.code } : {}),
      ...(err.details || {}),
    });
    return;
  }

  // Controllers that call schema.parse(req.body) directly (rather than going
  // through the validate() middleware) throw a raw ZodError on bad input —
  // without this it fell through to the generic 500 below, masking ordinary
  // validation failures as server errors.
  if (err instanceof ZodError) {
    const flat = err.flatten();
    res.status(400).json({ error: firstFieldProblem(flat.fieldErrors, flat.formErrors), details: flat.fieldErrors });
    return;
  }

  // Body-size and upload limits are the person's to fix, not a server fault:
  // say so, with the limit, instead of "Something went wrong on our side".
  const tooBig = err as { type?: string; code?: string; limit?: number };
  if (tooBig.type === 'entity.too.large' || tooBig.code === 'LIMIT_FILE_SIZE') {
    const mb = typeof tooBig.limit === 'number' && tooBig.limit > 0 ? Math.round(tooBig.limit / 1024 / 1024) : null;
    res.status(413).json({ error: mb ? `That is too large to upload. The limit is ${mb} MB.` : 'That file is too large to upload.', code: 'too_large' });
    return;
  }
  if (tooBig.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'That request could not be read. Please try again.' });
    return;
  }

  /*
   * Everything else used to become the string "Internal server error", full
   * stop. The detail went to the server log and the person looking at the
   * screen got nothing they could act on or even repeat back — which turns
   * every failure into a guessing game for whoever has to fix it.
   *
   * Two things change that, without putting internals on the wire:
   *
   *   - A reference. The same short id goes in the log line and in the
   *     response, so "it failed, ref a1b2c3d4" is enough to find the exact
   *     error.
   *   - A plain sentence for the database errors that have an obvious human
   *     cause. A missing table means a migration has not been run, and saying
   *     so is worth far more than a 500.
   */
  const ref = crypto.randomUUID().slice(0, 8);
  console.error(`Error [ref:${ref}]:`, err);

  const explained = explainDatabaseError(err);
  res.status(explained ? explained.status : 500).json({
    error: explained ? forAudience(explained.message, (req as { userEmail?: string }).userEmail) : 'Something went wrong on our side.',
    ref,
  });
}

/**
 * A readable sentence for the Postgres failures that have a human cause.
 *
 * Deliberately a fixed list. Anything unrecognised stays generic, so a message
 * we have not vetted can never reach a client — the reference id is how those
 * get diagnosed instead.
 */
function explainDatabaseError(err: unknown): { message: string; status: number } | null {
  const code = (err as { code?: string })?.code;
  if (!code) return null;

  switch (code) {
    case '42P01':
      return {
        message: 'The database is missing a table this needs — a migration has not been run yet.',
        status: 503,
      };
    case '42703':
      return {
        message: 'The database is missing a column this needs — a migration has not been run yet.',
        status: 503,
      };
    case '23505':
      return { message: 'That already exists.', status: 409 };
    case '23503':
      return { message: 'That refers to something which no longer exists.', status: 409 };
    case '23502':
      return { message: 'A required field was left empty.', status: 400 };
    case '22P02':
    case '22003':
      return { message: 'One of those values was the wrong type or out of range.', status: 400 };
    case '42501':
      return { message: 'The database refused that write — a row-level security policy blocked it.', status: 403 };
    case 'PGRST116':
      return { message: 'Not found.', status: 404 };
    default:
      return null;
  }
}
