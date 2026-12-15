export class AppError extends Error {
  constructor(status, code, message, details = undefined, headers = undefined) {
    super(message || code)
    this.name = 'AppError'
    this.status = status
    this.code = code
    this.details = details
    this.headers = headers || {}
  }
}

export class ValidationError extends AppError {
  constructor(details, message = 'Requête invalide') {
    super(422, 'validation_error', message, details)
    this.name = 'ValidationError'
  }
}

export function bad(message, details = undefined) {
  return new AppError(400, 'bad_request', message, details)
}
