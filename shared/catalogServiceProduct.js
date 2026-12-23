const normalizeCatalogText = (value = '') => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .trim()

export const isCatalogServiceProduct = (product = {}) => {
  const metadata = product.bot_metadata && typeof product.bot_metadata === 'object' ? product.bot_metadata : {}
  const category = normalizeCatalogText(product.category)
  const name = normalizeCatalogText(product.name)
  const text = normalizeCatalogText([
    product.name,
    product.category,
    product.description,
    metadata.product_type,
  ].filter(Boolean).join(' '))

  if (/racao|petisco|medicamento|acessorio|areia|brinquedo/.test(category)) return false
  if (/banheira|banho (?:a )?seco|brinquedo|casinha|roupa|shampoo|varinha/.test(name)) return false
  if (/pacote.*banho|banho.*pacote/.test(name)) return false

  return metadata.product_type === 'servico'
    || category === 'servico'
    || /banho|tosa|tosagem|tosar|trim|stripping|acabamento|desembolo|escovac|hidrat|higieniz|consulta|vacina|exame|cirurg|ultrassom|castr|curativo|microchip/.test(text)
}
