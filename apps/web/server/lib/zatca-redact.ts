/**
 * EGS units hold the device signing key and the ZATCA CSID secrets. None of
 * them is needed by a client, so they never leave the server.
 */
export function redactEgsUnit<T extends Record<string, unknown>>(unit: T) {
  const {
    privateKeyEncrypted: _privateKey,
    complianceSecret: _complianceSecret,
    productionSecret: _productionSecret,
    ...safe
  } = unit as T & {
    privateKeyEncrypted?: unknown;
    complianceSecret?: unknown;
    productionSecret?: unknown;
  };
  return safe;
}
