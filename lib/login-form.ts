export const PASSWORD_LOGIN_PATH = "/auth/login";

const loginErrors = {
  "missing-credentials": "Enter your email and password.",
  "invalid-credentials": "Email or password was not accepted.",
  "invalid-enrollment": "This enrollment is invalid, disabled, belongs to another email, or conflicts with your existing account role.",
  "unavailable": "Ravoge could not sign you in right now. Please try again.",
} as const;

export type LoginError = keyof typeof loginErrors;

export function getLoginErrorMessage(code?: string) {
  if (code && Object.hasOwn(loginErrors, code)) return loginErrors[code as LoginError];
}
