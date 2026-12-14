
import { useEffect, useMemo, useState } from 'react'

// ============================================================
// CONFIGURATION
// ============================================================

const API_BASE = 'https://optcgapi.com/api/'

const API_ENDPOINTS = {
  sets: 'allSetCards/',
  decks: 'allSTCards/',
  promos: 'allPromoCards/',
  don: 'allDonCards/',
}

const CACHE_TTL = 7 * 24 * 60 * 60 * 1000

const DB_NAME = 'one-piece-reader'
const DB_STORE = 'datasets'

const TRANSLATIONS_KEY = 'opr-translations-v2'
const DECK_LIST_KEY = 'opr-decklist-v2'
const COLLECTIONS_KEY = 'opr-collections-v1'
const LANGUAGE_KEY = 'opr-language-v1'
const ART_MODE_KEY = 'opr-art-mode-v1'

// ============================================================
// TRANSLATION PROMPT
// Instruções de tradução preservadas.
// Única adição: orientação de formatação visual.
// ============================================================

const TRANSLATION_PROMPT = `
Você é um tradutor especializado em One Piece Card Game.

Traduza exclusivamente os textos descritivos das cartas
para português brasileiro natural, claro e compreensível.

REGRAS OBRIGATÓRIAS:

1. Traduza SOMENTE o conteúdo de text_original.

2. NÃO traduza nomes de cartas, personagens, custos,
   atributos, características, cores, valores, raridades
   ou qualquer informação que não faça parte do texto
   descritivo da carta.

3. NÃO traduza keywords e termos oficiais do One Piece TCG.

   Exemplos:
   Rush, Blocker, Banish, Double Attack, Trigger,
   Counter, DON!! e outras keywords oficiais.

4. Preserve essas expressões exatamente como aparecem
   no original, sem traduzir ou modificar sua grafia.

5. Traduza naturalmente as frases comuns que acompanham
   essas keywords.

6. Preserve rigorosamente todos os números, símbolos,
   condições, custos, restrições e instruções mecânicas.

7. Não invente, resuma, omita ou modifique nenhum efeito.

8. Preserve os identificadores originais das cartas.

9. Não omita nenhuma carta recebida.

10. Cada carta deve aparecer apenas uma vez na resposta.

FORMATAÇÃO VISUAL:

- Preserve as quebras de linha quando separarem efeitos.
- Utilize **negrito** para destacar os rótulos dos efeitos
  quando isso melhorar a leitura.
- Não utilize HTML.
- Não altere o conteúdo mecânico para fins de formatação.

FORMATO DE SAÍDA:

Retorne exclusivamente JSON válido.
Não utilize Markdown em volta do JSON, blocos de código
ou explicações adicionais.

Estrutura:

{
  "translations": [
    {
      "id": "OP01-001",
      "text_pt": "Texto traduzido para português"
    }
  ]
}

Não adicione campos.
Não traduza os IDs.
Não inclua nomes ou informações adicionais.

A seguir estão os textos originais:
`

// ============================================================
// STORAGE
// ============================================================

function readStoredValue(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

function readTranslations() {
  try {
    const value = JSON.parse(
      localStorage.getItem(TRANSLATIONS_KEY) ?? '{}'
    )

    return value &&
      typeof value === 'object' &&
      !Array.isArray(value)
      ? value
      : {}
  } catch {
    return {}
  }
}

function saveTranslations(value) {
  localStorage.setItem(
    TRANSLATIONS_KEY,
    JSON.stringify(value)
  )
}

// ============================================================
// DECK LIST
// ============================================================

function normalizeId(value) {
  return String(value ?? '').trim().toUpperCase()
}

function parseDeckList(source) {
  const entries = new Map()
  const errors = []

  String(source ?? '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()

    if (!line || line.startsWith('#') || line.startsWith('//')) {
      return
    }

    const match = line.match(
      /^(\d+)\s*x\s*([A-Z0-9!]+(?:[-_][A-Z0-9!]+)*)$/i
    )

    if (!match) {
      errors.push({
        line: index + 1,
        content: line,
        message: 'Formato inválido. Exemplo: 4xOP13-082',
      })
      return
    }

    const quantity = Number(match[1])
    const id = normalizeId(match[2])

    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      errors.push({
        line: index + 1,
        content: line,
        message: 'Quantidade inválida.',
      })
      return
    }

    const previous = entries.get(id)

    if (previous) {
      previous.quantity += quantity
    } else {
      entries.set(id, { id, quantity })
    }
  })

  return {
    entries: [...entries.values()],
    errors,
  }
}

function getCardCategory(id) {
  if (/^ST\d{2}-/i.test(id)) return 'decks'
  if (/^P-/i.test(id)) return 'promos'
  if (/^DON/i.test(id)) return 'don'

  return 'sets'
}

// ============================================================
// API NORMALIZATION
// ============================================================

function extractCardRecords(payload) {
  const records = []
  const visited = new WeakSet()

  function visit(value) {
    if (!value || typeof value !== 'object') return
    if (visited.has(value)) return

    visited.add(value)

    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }

    const id =
      value.card_set_id ??
      value.card_id ??
      value.id

    const hasCardFields = [
      'card_name',
      'card_text',
      'card_image',
      'card_image_id',
    ].some(key => key in value)

    if (id && hasCardFields) {
      records.push(value)
      return
    }

    Object.values(value).forEach(visit)
  }

  visit(payload)

  return records
}

function cleanCardText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim()
}

function normalizeApiCard(record) {
  const id = normalizeId(
    record.card_set_id ??
    record.card_id ??
    record.id
  )

  const image = String(
    record.card_image ??
    record.card_image_url ??
    record.image_url ??
    ''
  )

  const imageId = String(
    record.card_image_id ?? ''
  )

  // A OPTCG API identifica artes alternativas com
  // sufixos como OP01-001_p1.

  const isAlternateArt =
    /[_-]p\d+$/i.test(imageId) ||
    /[_-]p\d+\.(png|jpg|jpeg|webp)(\?|$)/i.test(image)

  return {
    id,
    name: record.card_name ?? 'Carta sem nome',
    originalText: cleanCardText(record.card_text ?? ''),
    image,
    imageId,
    isAlternateArt,
  }
}

// ============================================================
// GROUP CARD ART VARIANTS
// ============================================================

function groupCardRecords(records) {
  const grouped = new Map()

  for (const record of records) {
    const card = normalizeApiCard(record)

    if (!card.id) continue

    if (!grouped.has(card.id)) {
      grouped.set(card.id, {
        id: card.id,
        name: card.name,
        originalText: card.originalText,
        artVariants: [],
      })
    }

    const group = grouped.get(card.id)

    if (!group.originalText && card.originalText) {
      group.originalText = card.originalText
    }

    if (!group.name || group.name === 'Carta sem nome') {
      group.name = card.name
    }

    if (!card.image) continue

    const variantKey = card.imageId || card.image

    const alreadyExists = group.artVariants.some(variant =>
      (variant.imageId || variant.image) === variantKey
    )

    if (!alreadyExists) {
      group.artVariants.push({
        image: card.image,
        imageId: card.imageId,
        isAlternateArt: card.isAlternateArt,
      })
    }
  }

  return [...grouped.values()].map(card => {
    card.artVariants.sort((a, b) => {
      if (a.isAlternateArt !== b.isAlternateArt) {
        return a.isAlternateArt ? 1 : -1
      }

      return a.imageId.localeCompare(b.imageId)
    })

    const baseArt = card.artVariants.find(
      variant => !variant.isAlternateArt
    )

    const alternateArts = card.artVariants.filter(
      variant => variant.isAlternateArt
    )

    return {
      ...card,
      image: baseArt?.image ?? card.artVariants[0]?.image ?? '',
      alternateArts,
    }
  })
}

// ============================================================
// INDEXEDDB
// ============================================================

let databasePromise = null

function openDatabase() {
  if (!('indexedDB' in window)) {
    return Promise.reject(
      new Error('IndexedDB indisponível.')
    )
  }

  if (databasePromise) return databasePromise

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)

    request.onupgradeneeded = () => {
      const db = request.result

      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE)
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

  return databasePromise
}

async function readCache(key) {
  try {
    const db = await openDatabase()

    return await new Promise((resolve, reject) => {
      const request = db
        .transaction(DB_STORE, 'readonly')
        .objectStore(DB_STORE)
        .get(key)

      request.onsuccess = () => {
        resolve(request.result ?? null)
      }

      request.onerror = () => reject(request.error)
    })
  } catch {
    return null
  }
}

async function writeCache(key, value) {
  try {
    const db = await openDatabase()

    await new Promise((resolve, reject) => {
      const transaction = db.transaction(
        DB_STORE,
        'readwrite'
      )

      transaction.objectStore(DB_STORE).put(value, key)

      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } catch (error) {
    console.warn('Erro ao salvar cache:', error)
  }
}

// ============================================================
// FETCH DATASET
// ============================================================

async function fetchDataset(category, forceRefresh = false) {
  // Nova chave para garantir que os dados antigos,
  // sem identificação de artes alternativas, sejam renovados.

  const cacheKey = `dataset-v3-${category}`

  const cached = await readCache(cacheKey)

  const isFresh =
    cached?.cards?.length > 0 &&
    Date.now() - cached.savedAt < CACHE_TTL

  if (!forceRefresh && isFresh) {
    return {
      cards: cached.cards,
      source: 'cache',
      stale: false,
    }
  }

  try {
    const endpoint = API_ENDPOINTS[category]

    if (!endpoint) {
      throw new Error(`Categoria inválida: ${category}`)
    }

    const response = await fetch(
      `${API_BASE}${endpoint}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      }
    )

    if (!response.ok) {
      throw new Error(
        `HTTP ${response.status}: ${endpoint}`
      )
    }

    const payload = await response.json()

    const records = extractCardRecords(payload)

    const cards = groupCardRecords(records)

    if (cards.length === 0) {
      throw new Error(
        `Nenhuma carta válida retornada em ${endpoint}.`
      )
    }

    await writeCache(cacheKey, {
      savedAt: Date.now(),
      cards,
    })

    return {
      cards,
      source: 'api',
      stale: false,
    }

  } catch (error) {
    if (cached?.cards?.length > 0) {
      return {
        cards: cached.cards,
        source: 'cache',
        stale: true,
        warning: error.message,
      }
    }

    if (error instanceof TypeError) {
      throw new Error(
        'Falha de rede ou CORS ao consultar a OPTCG API. ' +
        'Confira a URL e o Console do navegador.'
      )
    }

    throw error
  }
}

// ============================================================
// ART RESOLUTION
// ============================================================

function getBaseArt(card) {
  if (!card) return null

  return (
    card.artVariants?.find(art => !art.isAlternateArt) ??
    card.artVariants?.[0] ??
    (card.image ? { image: card.image } : null)
  )
}

function getDisplayedArt(card, mode, alternateIndex = 0) {
  if (!card) return null

  if (mode === 'alternate' && card.alternateArts?.length) {
    return card.alternateArts[alternateIndex] ??
      card.alternateArts[0]
  }

  return getBaseArt(card)
}

// ============================================================
// CLIPBOARD
// ============================================================

async function copyText(value) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Fallback.
  }

  try {
    const textarea = document.createElement('textarea')

    textarea.value = value
    textarea.readOnly = true
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'

    document.body.appendChild(textarea)

    textarea.focus()
    textarea.select()
    textarea.setSelectionRange(0, value.length)

    const success = document.execCommand('copy')

    textarea.remove()

    return success
  } catch {
    return false
  }
}

// ============================================================
// RICH TEXT
// ============================================================

function renderInlineRichText(line, lineIndex) {
  const tokens = line.split(
    /(\*\*[^*]+\*\*|\[[^\]]+\])/g
  )

  return tokens.map((token, index) => {
    if (token.startsWith('**') && token.endsWith('**')) {
      return (
        <strong key={`${lineIndex}-${index}`}>
          {token.slice(2, -2)}
        </strong>
      )
    }

    if (token.startsWith('[') && token.endsWith(']')) {
      return (
        <span
          key={`${lineIndex}-${index}`}
          className="effect-tag"
        >
          {token}
        </span>
      )
    }

    return token
  })
}

function RichText({ text }) {
  const lines = String(text ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .split(/\r?\n/)

  return (
    <div className="rich-text">
      {lines.map((line, index) => (
        <div
          key={index}
          className={line.trim() ? 'rich-line' : 'rich-line rich-spacer'}
        >
          {renderInlineRichText(line, index)}
        </div>
      ))}
    </div>
  )
}

// ============================================================
// SMALL COMPONENTS
// ============================================================

function Notice({ notice }) {
  if (!notice) return null

  const variants = {
    success: 'notice-success',
    warning: 'notice-warning',
    error: 'notice-error',
    info: 'notice-info',
  }

  return (
    <div
      role="status"
      className={`cyber-notice ${variants[notice.type] ?? variants.info}`}
    >
      {notice.text}
    </div>
  )
}

function SegmentedControl({
  value,
  options,
  onChange,
  disabled = false,
}) {
  return (
    <div className="cyber-segment" role="group">
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          disabled={disabled || option.disabled}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={
            value === option.value
              ? 'cyber-segment-button is-active'
              : 'cyber-segment-button'
          }
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}



function readCollections() {
  try {
    const stored = JSON.parse(
      localStorage.getItem(COLLECTIONS_KEY) ?? 'null'
    )

    if (Array.isArray(stored)) {
      return stored.filter(item =>
        item &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.deckList === 'string'
      )
    }

    const legacyDeckList = localStorage.getItem(DECK_LIST_KEY) ?? ''

    if (legacyDeckList.trim()) {
      return [{
        id: `legacy-${Date.now()}`,
        name: 'Minha coleção',
        deckList: legacyDeckList,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }]
    }
  } catch {
    // A biblioteca começa vazia se o armazenamento estiver indisponível.
  }

  return []
}
// ============================================================
// MAIN APPLICATION
// ============================================================

export default function App() {
  // ----------------------------------------------------------
  // STATE
  // ----------------------------------------------------------

  const [collections, setCollections] = useState(readCollections)
  const [activeCollectionId, setActiveCollectionId] = useState(null)
  const [screen, setScreen] = useState('library')

  const [collectionName, setCollectionName] = useState('')
  const [deckList, setDeckList] = useState('')
  const [deckCards, setDeckCards] = useState([])

  const [selectedId, setSelectedId] = useState(null)
  const [translations, setTranslations] = useState(readTranslations)

  const [language, setLanguage] = useState(() =>
    readStoredValue(LANGUAGE_KEY, 'pt')
  )

  const [artMode, setArtMode] = useState(() =>
    readStoredValue(ART_MODE_KEY, 'standard')
  )

  const [alternateIndex, setAlternateIndex] = useState(0)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [translationToolsOpen, setTranslationToolsOpen] = useState(false)
  const [rawText, setRawText] = useState('')
  const [pasteText, setPasteText] = useState('')
  const [notice, setNotice] = useState(null)
  const [loadReport, setLoadReport] = useState(null)

  // ----------------------------------------------------------
  // PERSISTENCE
  // ----------------------------------------------------------

  useEffect(() => {
    try {
      localStorage.setItem(COLLECTIONS_KEY, JSON.stringify(collections))
    } catch (error) {
      console.warn('Não foi possível salvar a biblioteca:', error)
    }
  }, [collections])

  useEffect(() => {
    try {
      localStorage.setItem(LANGUAGE_KEY, language)
    } catch {
      // Ignora indisponibilidade.
    }
  }, [language])

  useEffect(() => {
    try {
      localStorage.setItem(ART_MODE_KEY, artMode)
    } catch {
      // Ignora indisponibilidade.
    }
  }, [artMode])

  // ----------------------------------------------------------
  // SERVICE WORKER
  // ----------------------------------------------------------

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return

    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .catch(error => {
        console.warn('Service Worker:', error)
      })
  }, [])

  // ----------------------------------------------------------
  // LOAD DECK
  // ----------------------------------------------------------

  async function handleLoadDeck(forceRefresh = false, sourceText = deckList) {
    setDeckList(sourceText)
    setNotice(null)
    setLoadReport(null)
    setRawText('')
    setSelectedId(null)
    setAlternateIndex(0)

    const parsed = parseDeckList(sourceText)

    if (parsed.entries.length === 0) {
      setDeckCards([])
      setLoadReport({
        invalidLines: parsed.errors,
        missing: [],
        categoryErrors: [],
        stale: [],
      })
      setNotice({
        type: 'error',
        text: 'Nenhuma carta válida encontrada na deck list.',
      })
      return
    }

    setLoading(true)

    try {
      const categories = [
        ...new Set(
          parsed.entries.map(entry => getCardCategory(entry.id))
        ),
      ]

      const results = await Promise.all(
        categories.map(async category => {
          try {
            const result = await fetchDataset(category, forceRefresh)
            return { category, result, error: null }
          } catch (error) {
            return {
              category,
              result: null,
              error: error instanceof Error ? error.message : String(error),
            }
          }
        })
      )

      const datasets = new Map()
      const categoryErrors = []
      const stale = []

      for (const item of results) {
        if (item.error) {
          categoryErrors.push({
            category: item.category,
            message: item.error,
          })
          continue
        }

        datasets.set(
          item.category,
          new Map(item.result.cards.map(card => [card.id, card]))
        )

        if (item.result.stale) {
          stale.push({
            category: item.category,
            message: item.result.warning,
          })
        }
      }

      const missing = []

      const catalog = parsed.entries.map(entry => {
        const category = getCardCategory(entry.id)
        const card = datasets.get(category)?.get(entry.id)

        if (!card) {
          missing.push(entry.id)
          const categoryError = categoryErrors.find(
            item => item.category === category
          )

          return {
            id: entry.id,
            quantity: entry.quantity,
            error: categoryError?.message ??
              'Carta não encontrada na base consultada.',
            alternateArts: [],
            artVariants: [],
          }
        }

        return {
          ...card,
          quantity: entry.quantity,
        }
      })

      setDeckCards(catalog)
      setLoadReport({
        invalidLines: parsed.errors,
        missing,
        categoryErrors,
        stale,
      })

      const found = catalog.filter(card => !card.error)
      const total = catalog.reduce((sum, card) => sum + card.quantity, 0)
      const altCount = found.filter(
        card => card.alternateArts?.length > 0
      ).length

      setNotice({
        type: missing.length || categoryErrors.length ? 'warning' : 'success',
        text:
          `${found.length}/${catalog.length} cartas encontradas · ` +
          `${total} cópias · ${altCount} cartas com Alternate Art disponível.`,
      })
    } catch (error) {
      console.error(error)
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setLoading(false)
    }
  }

  // ----------------------------------------------------------
  // COLLECTION MANAGEMENT
  // ----------------------------------------------------------

  function createCollection() {
    const name = collectionName.trim() || `Deck ${collections.length + 1}`
    const list = deckList.trim()

    if (!list) {
      setNotice({
        type: 'error',
        text: 'Cole uma deck list antes de criar a coleção.',
      })
      return
    }

    if (parseDeckList(list).entries.length === 0) {
      setNotice({
        type: 'error',
        text: 'Não encontrei nenhuma linha válida na deck list.',
      })
      return
    }

    const now = Date.now()
    const id = globalThis.crypto?.randomUUID?.() ??
      `collection-${now}-${Math.random().toString(36).slice(2, 8)}`

    const collection = {
      id,
      name,
      deckList: list,
      createdAt: now,
      updatedAt: now,
    }

    setCollections(current => [...current, collection])
    setActiveCollectionId(id)
    setCollectionName(name)
    setDeckList(list)
    setScreen('deck')
    setSearch('')
    setTranslationToolsOpen(false)
    handleLoadDeck(false, list)
  }

  function saveCollection() {
    if (!activeCollectionId) {
      createCollection()
      return
    }

    const name = collectionName.trim()

    if (!name) {
      setNotice({
        type: 'error',
        text: 'Dê um nome para esta coleção antes de salvar.',
      })
      return
    }

    const updated = collections.map(collection =>
      collection.id === activeCollectionId
        ? {
            ...collection,
            name,
            deckList,
            updatedAt: Date.now(),
          }
        : collection
    )

    setCollections(updated)
    setNotice({
      type: 'success',
      text: `Coleção "${name}" salva neste dispositivo.`,
    })
  }

  function openCollection(collection) {
    setActiveCollectionId(collection.id)
    setCollectionName(collection.name)
    setDeckList(collection.deckList)
    setScreen('deck')
    setSearch('')
    setSelectedId(null)
    setTranslationToolsOpen(false)
    handleLoadDeck(false, collection.deckList)
  }

  function deleteCollection(id) {
    const collection = collections.find(item => item.id === id)
    if (!collection) return

    const confirmed = window.confirm(
      `Excluir a coleção "${collection.name}"? Esta ação não pode ser desfeita.`
    )

    if (!confirmed) return

    setCollections(current => current.filter(item => item.id !== id))

    if (activeCollectionId === id) {
      setActiveCollectionId(null)
      setDeckCards([])
      setDeckList('')
      setCollectionName('')
      setSelectedId(null)
      setScreen('library')
    }

    setNotice({
      type: 'success',
      text: `Coleção "${collection.name}" excluída.`,
    })
  }

  function returnToLibrary() {
    setScreen('library')
    setActiveCollectionId(null)
    setCollectionName('')
    setDeckList('')
    setDeckCards([])
    setSelectedId(null)
    setSearch('')
    setTranslationToolsOpen(false)
    setNotice(null)
    setLoadReport(null)
  }

  // ----------------------------------------------------------
  // DERIVED DATA
  // ----------------------------------------------------------

  const selectedCard = deckCards.find(card => card.id === selectedId)
  const selectedCardIndex = deckCards.findIndex(card => card.id === selectedId)
  const foundCards = deckCards.filter(card => !card.error)

  const translatedCount = foundCards.filter(card =>
    Object.prototype.hasOwnProperty.call(translations, card.id)
  ).length

  const totalCopies = deckCards.reduce(
    (sum, card) => sum + card.quantity,
    0
  )

  const cardsWithAlternateArt = foundCards.filter(
    card => card.alternateArts?.length > 0
  ).length

  const filteredCards = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return deckCards

    return deckCards.filter(card =>
      card.id.toLowerCase().includes(term) ||
      card.name?.toLowerCase().includes(term)
    )
  }, [deckCards, search])

  const selectedAlternates = selectedCard?.alternateArts ?? []
  const displayedArt = selectedCard
    ? getDisplayedArt(selectedCard, artMode, alternateIndex)
    : null

  function handleSelectCard(id) {
    setSelectedId(id)
    setAlternateIndex(0)
    setNotice(null)
  }

  function navigateCard(direction) {
    const nextCard = deckCards[selectedCardIndex + direction]
    if (!nextCard) return

    setSelectedId(nextCard.id)
    setAlternateIndex(0)
    setNotice(null)
  }

  // ----------------------------------------------------------
  // RAW DATA + PROMPT
  // ----------------------------------------------------------

  async function handleGetRawData() {
    if (foundCards.length === 0) {
      setNotice({
        type: 'error',
        text: 'Carregue um deck com cartas encontradas primeiro.',
      })
      return
    }

    const cardsWithText = foundCards
      .filter(card => card.originalText.trim())
      .map(card => ({
        id: card.id,
        text_original: card.originalText,
      }))

    if (cardsWithText.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma carta possui texto descritivo.',
      })
      return
    }

    const fullText = [
      TRANSLATION_PROMPT.trim(),
      '',
      JSON.stringify({ cards: cardsWithText }, null, 2),
    ].join('\n')

    setRawText(fullText)
    const copied = await copyText(fullText)

    setNotice({
      type: copied ? 'success' : 'warning',
      text: copied
        ? `${cardsWithText.length} textos e o prompt foram copiados.`
        : 'Conteúdo gerado. Copie pela caixa abaixo.',
    })
  }

  // ----------------------------------------------------------
  // APPLY TRANSLATIONS
  // ----------------------------------------------------------

  function handleApplyTranslations() {
    try {
      const cleanText = pasteText
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')

      const parsed = JSON.parse(cleanText)

      if (!Array.isArray(parsed.translations)) {
        throw new Error('O JSON precisa conter o array translations.')
      }

      const allowedIds = new Set(foundCards.map(card => card.id))
      const processed = new Set()
      const updated = { ...translations }
      let applied = 0
      let ignored = 0

      for (const entry of parsed.translations) {
        const id = normalizeId(entry.id)

        if (
          !allowedIds.has(id) ||
          processed.has(id) ||
          typeof entry.text_pt !== 'string'
        ) {
          ignored++
          continue
        }

        updated[id] = entry.text_pt
        processed.add(id)
        applied++
      }

      if (!applied) {
        throw new Error(
          'Nenhuma tradução válida encontrada para as cartas deste deck.'
        )
      }

      saveTranslations(updated)
      setTranslations(updated)
      setLanguage('pt')
      setNotice({
        type: 'success',
        text:
          `${applied} tradução(ões) aplicada(s). ` +
          `${ignored} registro(s) ignorado(s).`,
      })
      setPasteText('')
    } catch (error) {
      setNotice({
        type: 'error',
        text: `Erro ao importar: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  // ----------------------------------------------------------
  // RENDER
  // ----------------------------------------------------------

  return (
    <div className="cyber-app">
      <div className="cyber-scanlines" aria-hidden="true" />

      <header className="cyber-header">
        <div className="cyber-header-inner">
          <div className="cyber-brand">
            <span className="cyber-brand-mark">OP</span>
            <div>
              <h1 className="cyber-title">
                DECK<span>_READER</span>
              </h1>
              <p className="cyber-caption">
                ONE PIECE CARD DATABASE / INTERFACE 02
              </p>
            </div>
          </div>

          <div className="cyber-actions">
            {screen === 'deck' && (
              <>
                <button
                  type="button"
                  onClick={() => setTranslationToolsOpen(value => !value)}
                  className="cyber-button cyber-button--secondary"
                >
                  {translationToolsOpen ? 'CLOSE [×]' : 'TRANSLATE [01]'}
                </button>
                <button
                  type="button"
                  onClick={returnToLibrary}
                  className="cyber-button cyber-button--secondary"
                >
                  DECK LIBRARY
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="cyber-main">
        {screen === 'library' ? (
          <>
            <section className="cyber-panel cyber-panel--main">
              <div className="cyber-section-heading">
                <div>
                  <p className="cyber-kicker">01 / LIBRARY</p>
                  <h2 className="cyber-heading">DECK COLLECTIONS</h2>
                  <p className="cyber-muted">
                    Crie, salve e abra seus decks. Tudo fica armazenado neste dispositivo.
                  </p>
                </div>
                <span className="cyber-count">
                  {collections.length} {collections.length === 1 ? 'DECK' : 'DECKS'}
                </span>
              </div>

              <div className="cyber-field">
                <label className="cyber-label" htmlFor="new-collection-name">
                  COLLECTION NAME
                </label>
                <input
                  id="new-collection-name"
                  type="text"
                  value={collectionName}
                  onChange={event => setCollectionName(event.target.value)}
                  placeholder="Ex.: Imu Control, Belo Betty..."
                  className="cyber-search"
                  maxLength={60}
                />
              </div>

              <div className="cyber-field">
                <label className="cyber-label" htmlFor="new-collection-list">
                  PASTE DECK LIST
                </label>
                <textarea
                  id="new-collection-list"
                  value={deckList}
                  onChange={event => setDeckList(event.target.value)}
                  placeholder={`1xOP13-079\n5xOP18-093\n4xOP13-082\n4xOP13-096\n4xOP13-098`}
                  rows={7}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className="cyber-textarea"
                />
              </div>

              <button
                type="button"
                onClick={createCollection}
                disabled={loading || !deckList.trim()}
                className="cyber-button cyber-button--primary cyber-button--wide"
              >
                CREATE COLLECTION & LOAD DECK →
              </button>
              <div className="mt-3">
                <Notice notice={notice} />
              </div>
              {loading && (
                <div className="cyber-loading">
                  <span className="cyber-spinner" />
                  <span>FETCHING CARD DATA...</span>
                </div>
              )}
            </section>

            <section className="cyber-catalog">
              <div className="cyber-section-heading">
                <div>
                  <p className="cyber-kicker">02 / SAVED DATA</p>
                  <h2 className="cyber-heading">YOUR LIBRARY</h2>
                  <p className="cyber-muted">
                    {collections.length
                      ? 'Selecione uma coleção para abrir ou remova decks que não usa mais.'
                      : 'Sua biblioteca ainda está vazia.'}
                  </p>
                </div>
              </div>

              {collections.length === 0 ? (
                <div className="cyber-empty">
                  <span className="cyber-empty-icon">[ 00 ]</span>
                  <h3>NO COLLECTIONS SAVED</h3>
                  <p>Insira uma deck list acima para criar sua primeira coleção.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {collections.map(collection => {
                    const parsed = parseDeckList(collection.deckList)
                    const copies = parsed.entries.reduce(
                      (sum, entry) => sum + entry.quantity,
                      0
                    )

                    return (
                      <article key={collection.id} className="cyber-panel">
                        <div className="cyber-section-heading">
                          <div>
                            <p className="cyber-kicker">SAVED COLLECTION</p>
                            <h3 className="cyber-heading">{collection.name}</h3>
                          </div>
                          <span className="cyber-count">
                            {parsed.entries.length} CARDS
                          </span>
                        </div>

                        <p className="cyber-muted">
                          {copies} total copies · {parsed.errors.length} invalid lines
                        </p>

                        <div className="cyber-actions cyber-actions--two">
                          <button
                            type="button"
                            onClick={() => openCollection(collection)}
                            className="cyber-button cyber-button--primary"
                          >
                            OPEN DECK →
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteCollection(collection.id)}
                            className="cyber-button cyber-button--secondary"
                          >
                            DELETE
                          </button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            {/* DECK INPUT AND COLLECTION DETAILS */}
            <section className="cyber-panel cyber-panel--main">
              <div className="cyber-section-heading">
                <div>
                  <p className="cyber-kicker">01 / COLLECTION</p>
                  <h2 className="cyber-heading">DECK CONFIGURATION</h2>
                  <p className="cyber-muted">
                    Edite a lista e salve as alterações na coleção atual.
                  </p>
                </div>
                <span className="cyber-status">
                  {loading ? 'SYNCING...' : 'READY'}
                </span>
              </div>

              <div className="cyber-field">
                <label className="cyber-label" htmlFor="collection-name">
                  COLLECTION NAME
                </label>
                <input
                  id="collection-name"
                  type="text"
                  value={collectionName}
                  onChange={event => setCollectionName(event.target.value)}
                  className="cyber-search"
                  maxLength={60}
                />
              </div>

              <div className="cyber-field">
                <label className="cyber-label" htmlFor="deck-list">
                  DECK LIST / OPTCG-SIM / LIGAONEPIECE
                </label>
                <textarea
                  id="deck-list"
                  value={deckList}
                  onChange={event => setDeckList(event.target.value)}
                  placeholder={`1xOP13-079\n5xOP18-093\n4xOP13-082\n4xOP13-096\n4xOP13-098`}
                  rows={7}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className="cyber-textarea"
                />
              </div>

              <div className="cyber-actions cyber-actions--two">
                <button
                  type="button"
                  onClick={() => handleLoadDeck(false)}
                  disabled={loading || !deckList.trim()}
                  className="cyber-button cyber-button--primary"
                >
                  {loading ? 'LOADING...' : 'LOAD DECK →'}
                </button>
                <button
                  type="button"
                  onClick={() => handleLoadDeck(true)}
                  disabled={loading || !deckList.trim()}
                  className="cyber-button cyber-button--secondary"
                >
                  ↻ FORCE REFRESH
                </button>
                <button
                  type="button"
                  onClick={saveCollection}
                  disabled={!collectionName.trim()}
                  className="cyber-button cyber-button--success"
                >
                  SAVE COLLECTION
                </button>
                <button
                  type="button"
                  onClick={returnToLibrary}
                  className="cyber-button cyber-button--secondary"
                >
                  BACK TO LIBRARY
                </button>
              </div>

              <div className="mt-3">
                <Notice notice={notice} />
              </div>
              {loading && (
                <div className="cyber-loading">
                  <span className="cyber-spinner" />
                  <span>FETCHING CARD DATA...</span>
                </div>
              )}
            </section>

            {/* LOAD REPORT */}
            {loadReport && (
              <section className="cyber-panel cyber-report">
                {loadReport.invalidLines.length > 0 && (
                  <div>
                    <p className="cyber-kicker warning-text">INVALID INPUT</p>
                    {loadReport.invalidLines.map((item, index) => (
                      <p key={index} className="cyber-report-line">
                        LINE {item.line}: {item.content} — {item.message}
                      </p>
                    ))}
                  </div>
                )}

                {loadReport.categoryErrors.length > 0 && (
                  <div>
                    <p className="cyber-kicker error-text">API ERRORS</p>
                    {loadReport.categoryErrors.map((item, index) => (
                      <p key={index} className="cyber-report-line">
                        {item.category}: {item.message}
                      </p>
                    ))}
                  </div>
                )}

                {loadReport.missing.length > 0 && (
                  <div>
                    <p className="cyber-kicker warning-text">UNRESOLVED CARD IDS</p>
                    <p className="cyber-report-line">
                      {loadReport.missing.join(', ')}
                    </p>
                  </div>
                )}

                {loadReport.stale.length > 0 && (
                  <div>
                    <p className="cyber-kicker warning-text">STALE CACHE</p>
                    {loadReport.stale.map((item, index) => (
                      <p key={index} className="cyber-report-line">
                        {item.category}: {item.message}
                      </p>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* TRANSLATION TOOLS */}
            {translationToolsOpen && (
              <section className="cyber-panel cyber-panel--translation">
                <div className="cyber-section-heading">
                  <div>
                    <p className="cyber-kicker">02 / LOCALIZATION</p>
                    <h2 className="cyber-heading">TRANSLATION LAB</h2>
                    <p className="cyber-muted">
                      ChatGPT assisted translation workflow.
                    </p>
                  </div>
                  <span className="cyber-neon-icon">✳</span>
                </div>

                <div className="cyber-progress-panel">
                  <div className="flex items-center justify-between gap-3">
                    <span className="cyber-label">TRANSLATION STATUS</span>
                    <span className="cyber-count">
                      {translatedCount}/{foundCards.length}
                    </span>
                  </div>
                  <div className="cyber-progress-track">
                    <div
                      className="cyber-progress-fill"
                      style={{
                        width: `${foundCards.length
                          ? translatedCount / foundCards.length * 100
                          : 0}%`,
                      }}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleGetRawData}
                  disabled={!foundCards.length}
                  className="cyber-button cyber-button--primary cyber-button--wide"
                >
                  GET RAW DATA + PROMPT →
                </button>

                {rawText && (
                  <div className="cyber-field">
                    <label className="cyber-label">
                      GENERATED PROMPT / ORIGINAL TEXTS
                    </label>
                    <textarea
                      value={rawText}
                      readOnly
                      rows={7}
                      className="cyber-textarea cyber-textarea--output"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const copied = await copyText(rawText)
                        setNotice({
                          type: copied ? 'success' : 'warning',
                          text: copied
                            ? 'FULL TEXT COPIED.'
                            : 'Selecione e copie manualmente.',
                        })
                      }}
                      className="cyber-button cyber-button--secondary cyber-button--wide"
                    >
                      COPY AGAIN
                    </button>
                  </div>
                )}

                <div className="cyber-separator" />

                <div className="cyber-field">
                  <label className="cyber-label">
                    PASTE TRANSLATIONS / JSON INPUT
                  </label>
                  <textarea
                    value={pasteText}
                    onChange={event => setPasteText(event.target.value)}
                    placeholder={'{\n  "translations": [ ... ]\n}'}
                    rows={8}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    className="cyber-textarea cyber-textarea--input"
                  />
                  <button
                    type="button"
                    onClick={handleApplyTranslations}
                    disabled={!pasteText.trim() || !foundCards.length}
                    className="cyber-button cyber-button--success cyber-button--wide"
                  >
                    APPLY TRANSLATIONS →
                  </button>
                </div>

                <p className="cyber-footnote">
                  LOCAL STORAGE / TRANSLATIONS ARE SAVED ON THIS DEVICE.
                </p>
              </section>
            )}

            {/* CARD DETAIL */}
            {selectedCard ? (
              <section className="cyber-detail">
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="cyber-back-button"
                >
                  ← BACK TO DECK
                </button>

                <div className="cyber-actions cyber-actions--two">
                  <button
                    type="button"
                    onClick={() => navigateCard(-1)}
                    disabled={selectedCardIndex <= 0}
                    className="cyber-button cyber-button--secondary"
                  >
                    ← PREVIOUS CARD
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateCard(1)}
                    disabled={selectedCardIndex < 0 || selectedCardIndex >= deckCards.length - 1}
                    className="cyber-button cyber-button--secondary"
                  >
                    NEXT CARD →
                  </button>
                </div>
                <p className="cyber-muted">
                  CARD {selectedCardIndex + 1} / {deckCards.length} · DECK ORDER
                </p>

                {selectedCard.error ? (
                  <div className="cyber-panel">
                    <p className="cyber-kicker error-text">CARD DATA UNAVAILABLE</p>
                    <h2 className="cyber-heading">{selectedCard.id}</h2>
                    <p className="cyber-muted">{selectedCard.error}</p>
                  </div>
                ) : (
                  <>
                    <div className="cyber-panel cyber-controls">
                      <div>
                        <p className="cyber-kicker">ARTWORK MODE</p>
                        <p className="cyber-muted">Select card illustration.</p>
                      </div>

                      <SegmentedControl
                        value={artMode}
                        onChange={setArtMode}
                        options={[
                          { value: 'standard', label: 'STANDARD' },
                          {
                            value: 'alternate',
                            label: `ALT ART (${selectedAlternates.length})`,
                            disabled: selectedAlternates.length === 0,
                          },
                        ]}
                      />

                      {artMode === 'alternate' && selectedAlternates.length > 1 && (
                        <div className="cyber-field">
                          <label className="cyber-label">PARALLEL ILLUSTRATION</label>
                          <select
                            value={alternateIndex}
                            onChange={event => setAlternateIndex(Number(event.target.value))}
                            className="cyber-select"
                          >
                            {selectedAlternates.map((art, index) => (
                              <option key={art.imageId || index} value={index}>
                                {art.imageId || `ALT ART ${index + 1}`}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {artMode === 'alternate' && selectedAlternates.length === 0 && (
                        <p className="cyber-muted">
                          Alternate Art não encontrada para esta carta na resposta da API.
                        </p>
                      )}
                    </div>

                    <div className="cyber-detail-grid">
                      <div className="cyber-art-column">
                        <div className="cyber-art-frame">
                          {displayedArt?.image ? (
                            <img
                              src={displayedArt.image}
                              alt={`${selectedCard.name} card artwork`}
                              className="cyber-card-image"
                            />
                          ) : (
                            <div className="cyber-image-placeholder">
                              NO IMAGE AVAILABLE
                            </div>
                          )}
                        </div>
                        <div className="cyber-art-caption">
                          {artMode === 'alternate' && selectedAlternates.length > 0
                            ? displayedArt?.imageId || 'ALTERNATE ART'
                            : 'STANDARD ART'}
                        </div>
                      </div>

                      <div className="cyber-info-column">
                        <div className="cyber-card-heading">
                          <p className="cyber-kicker">{selectedCard.id}</p>
                          <h2 className="cyber-card-name">{selectedCard.name}</h2>
                          <p className="cyber-muted">
                            DECK QUANTITY: {selectedCard.quantity}x
                          </p>
                        </div>

                        <div className="cyber-panel cyber-language-panel">
                          <div>
                            <p className="cyber-kicker">TEXT LANGUAGE</p>
                            <p className="cyber-muted">Select preferred language.</p>
                          </div>
                          <SegmentedControl
                            value={language}
                            onChange={setLanguage}
                            options={[
                              { value: 'pt', label: '🇧🇷 PORTUGUÊS' },
                              { value: 'en', label: '🇺🇸 ENGLISH' },
                            ]}
                          />
                        </div>

                        <div className="cyber-panel cyber-effect-panel">
                          <div className="cyber-effect-header">
                            <span className="cyber-kicker">CARD EFFECT / TEXT</span>
                            <span className={
                              language === 'pt'
                                ? 'language-indicator pt'
                                : 'language-indicator en'
                            }>
                              {language === 'pt' ? '🇧🇷 PT-BR' : '🇺🇸 EN'}
                            </span>
                          </div>

                          {language === 'pt' &&
                          !Object.prototype.hasOwnProperty.call(translations, selectedCard.id) ? (
                            <div className="cyber-empty-translation">
                              <span className="cyber-empty-icon">[ ! ]</span>
                              <p>Portuguese translation not available.</p>
                              <button
                                type="button"
                                onClick={() => setLanguage('en')}
                                className="cyber-inline-action"
                              >
                                VIEW ORIGINAL ENGLISH →
                              </button>
                            </div>
                          ) : (
                            <RichText
                              text={
                                language === 'pt'
                                  ? translations[selectedCard.id]
                                  : selectedCard.originalText
                              }
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </section>
            ) : (
              <section className="cyber-catalog">
                <div className="cyber-section-heading">
                  <div>
                    <p className="cyber-kicker">03 / COLLECTION</p>
                    <h2 className="cyber-heading">{collectionName || 'DECK DATABASE'}</h2>
                    <p className="cyber-muted">
                      {deckCards.length
                        ? `${deckCards.length} UNIQUE CARDS / ${totalCopies} TOTAL COPIES`
                        : 'AWAITING DECK INPUT'}
                    </p>
                  </div>
                  <span className="cyber-count">
                    {translatedCount}/{foundCards.length} PT
                  </span>
                </div>

                {deckCards.length > 0 && (
                  <>
                    <div className="cyber-panel cyber-controls">
                      <div>
                        <p className="cyber-kicker">GLOBAL ART MODE</p>
                        <p className="cyber-muted">
                          {cardsWithAlternateArt} cards with alternate art available.
                        </p>
                      </div>
                      <SegmentedControl
                        value={artMode}
                        onChange={setArtMode}
                        options={[
                          { value: 'standard', label: 'STANDARD' },
                          {
                            value: 'alternate',
                            label: 'ALT ART',
                            disabled: cardsWithAlternateArt === 0,
                          },
                        ]}
                      />
                    </div>

                    <input
                      type="search"
                      value={search}
                      onChange={event => setSearch(event.target.value)}
                      placeholder="SEARCH / CARD NAME / CARD ID..."
                      className="cyber-search"
                    />
                  </>
                )}

                {deckCards.length === 0 && !loading ? (
                  <div className="cyber-empty">
                    <span className="cyber-empty-icon">[ 00 ]</span>
                    <h3>NO DECK LOADED</h3>
                    <p>Cole uma deck list e inicie o carregamento.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 md:grid-cols-5 lg:grid-cols-6">
                    {filteredCards.map(card => {
                      const art = getDisplayedArt(card, artMode)

                      return (
                        <button
                          type="button"
                          key={card.id}
                          onClick={() => handleSelectCard(card.id)}
                          className="cyber-card-tile"
                        >
                          <div className="cyber-card-frame">
                            {art?.image && !card.error ? (
                              <img
                                src={art.image}
                                alt={card.name}
                                loading="lazy"
                                className="cyber-card-image"
                              />
                            ) : (
                              <div className="cyber-image-placeholder">
                                {card.error ? 'ERROR' : card.id}
                              </div>
                            )}

                            <span className="cyber-quantity">{card.quantity}x</span>

                            {Object.prototype.hasOwnProperty.call(translations, card.id) && (
                              <span className="cyber-translated-mark">PT</span>
                            )}

                            {artMode === 'alternate' && card.alternateArts?.length > 0 && (
                              <span className="cyber-alt-mark">ALT</span>
                            )}
                          </div>

                          <div className="cyber-card-meta">
                            <strong>{card.id}</strong>
                            <span>{card.name || 'UNKNOWN CARD'}</span>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )}

                {deckCards.length > 0 && filteredCards.length === 0 && (
                  <div className="cyber-empty">NO MATCHING CARDS.</div>
                )}
              </section>
            )}
          </>
        )}

        <footer className="cyber-footer">
          <span>DECK_READER / SYSTEM END</span>
          <span>POWERED BY OPTCG API</span>
        </footer>
      </main>
    </div>
  )
}
