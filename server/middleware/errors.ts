import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'REQUEST_FAILED', public details?: unknown) {
    super(message);
  }
}

export const notFound: RequestHandler = (req, res) => {
  res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Recurso nao encontrado.' }, requestId: req.requestId });
};

export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  const isCastError = error && error.name === 'CastError';
  const isDuplicateKeyError = Boolean(error && (error.code === 11000 || error.name === 'MongoServerError' && error.code === 11000));
  const status = error instanceof HttpError ? error.status : error instanceof ZodError ? 400 : isCastError ? 400 : isDuplicateKeyError ? 409 : 500;
  const code = error instanceof HttpError ? error.code : error instanceof ZodError ? 'VALIDATION_ERROR' : isCastError ? 'INVALID_IDENTIFIER' : isDuplicateKeyError ? 'DUPLICATE_RESOURCE' : 'INTERNAL_ERROR';
  const message = status === 500
    ? 'Nao foi possivel concluir a operacao.'
    : isCastError
    ? 'Identificador invalido.'
    : isDuplicateKeyError
    ? 'Ja existe um registro cadastrado com este nome nesta loja.'
    : error instanceof ZodError
    ? (error.issues?.[0]?.message && !error.issues[0].message.startsWith('Too') && !error.issues[0].message.startsWith('Invalid')
        ? error.issues[0].message
        : 'Dados inválidos ou incompletos. Verifique os campos informados.')
    : error.message;

  if (status === 500) {
    console.error(JSON.stringify({ level: 'error', requestId: req.requestId, route: req.route?.path, message: error?.message, stack: error?.stack }));
  }

  const fieldErrors = error instanceof ZodError ? error.flatten().fieldErrors : undefined;
  const details = error instanceof HttpError ? error.details : undefined;
  res.status(status).json({ success: false, error: { code, message, ...(fieldErrors ? { fieldErrors } : {}), ...(details ? { details } : {}) }, requestId: req.requestId });
};

// API routes use named scalar params. Keep P on both sides so callers with an
// Express 5 wildcard can explicitly declare its string[] without a cast.
export function asyncRoute<P extends Record<string, string | string[]> = Record<string, string>>(handler: RequestHandler<NoInfer<P>>): RequestHandler<NoInfer<P>> {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
