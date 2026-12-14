const STATUS_TEXT = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
}

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message)
    this.status = status
    this.details = details
  }
}

export const badRequest = (message, details) => new HttpError(400, message, details)
export const unauthorized = (message = 'Authentication required') => new HttpError(401, message)
export const forbidden = (message = 'You do not have permission to perform this action') =>
  new HttpError(403, message)
export const notFound = (message = 'Resource not found') => new HttpError(404, message)
export const conflict = (message, details) => new HttpError(409, message, details)
export const unprocessable = (message, details) => new HttpError(422, message, details)

/** Single-field validation error in the same shape `validate()` produces. */
export const fieldError = (field, message) =>
  unprocessable('Validation failed', [{ field, message }])

export const sendData = (res, data, status = 200) => res.status(status).json({ data })
export const sendList = (res, data, meta) => res.json({ data, meta })
export const sendEmpty = (res) => res.status(204).end()

/** Wraps a handler so thrown errors (sync or async) reach the error middleware. */
export const handle = (fn) => (req, res, next) => {
  try {
    const result = fn(req, res, next)
    if (result && typeof result.catch === 'function') result.catch(next)
  } catch (error) {
    next(error)
  }
}

export function errorHandler(error, _req, res, _next) {
  let status = 500
  let message = 'Internal server error'
  let details

  if (error instanceof HttpError) {
    status = error.status
    message = error.message
    details = error.details
  } else if (error?.type === 'entity.parse.failed') {
    status = 400
    message = 'Malformed JSON body'
  } else if (error?.name === 'MulterError') {
    status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400
    message = error.message
  } else {
    console.error('[mock-api] unhandled error', error)
  }

  res.status(status).json({
    statusCode: status,
    error: STATUS_TEXT[status] ?? 'Error',
    message,
    ...(details === undefined ? {} : { details }),
  })
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    statusCode: 404,
    error: 'Not Found',
    message: `Cannot ${req.method} ${req.originalUrl}`,
  })
}
