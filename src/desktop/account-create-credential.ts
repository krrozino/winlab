export const ACCOUNT_PASSWORD_MIN = 4;
export const ACCOUNT_PASSWORD_MAX = 127;
export const ADMIN_PASSWORD_RECOMMENDED_MIN = 12;

export const ACCOUNT_PASSWORD_ERROR =
  `Use uma senha de ${ACCOUNT_PASSWORD_MIN} a ${ACCOUNT_PASSWORD_MAX} caracteres, sem caractere nulo.`;
export const SHORT_ADMIN_PASSWORD_WARNING =
  `Senhas administrativas com menos de ${ADMIN_PASSWORD_RECOMMENDED_MIN} caracteres são mais fáceis de adivinhar. Prefira uma senha longa e exclusiva.`;

export function isValidAccountCreateCredential(password: string): boolean {
  return password.length >= ACCOUNT_PASSWORD_MIN && isValidRecoveryCredential(password);
}

export function isValidRecoveryCredential(password: string): boolean {
  return password.length > 0 && password.length <= ACCOUNT_PASSWORD_MAX && !password.includes("\0");
}

export function hasMatchingAccountCreateCredential(password: string, confirmation: string): boolean {
  return password === confirmation && isValidAccountCreateCredential(password);
}
