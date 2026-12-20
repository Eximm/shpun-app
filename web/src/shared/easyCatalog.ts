export type EasyConnectors = { easyEnabled: boolean; flexEasy: boolean }

// Only the two parent plans accepted by the Easy connector. SHM supplies terms and availability.
export function easyCatalog<T extends { serviceId: number; category: string; price: number }>(
  rows: T[], flags: EasyConnectors,
): T[] {
  return rows.filter(row => row.category === 'remnawave' &&
    Number.isFinite(row.price) && row.price >= 0 &&
    ((row.serviceId === 59 && flags.easyEnabled === true) ||
     (row.serviceId === 51 && flags.flexEasy === true)))
}
