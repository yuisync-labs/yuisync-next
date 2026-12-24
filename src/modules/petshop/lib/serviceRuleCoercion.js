import { serviceSpeciesTarget } from './appointmentServices'

export const optionalWeight = (value) => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(String(value).replace(',', '.'))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export const normalizeSpeciesTarget = (value, fallback = {}) => (
  serviceSpeciesTarget({ ...fallback, species_target: value })
)
