
const CACHE_NAME = 'opr-images-v1'
const MAX_IMAGES = 250

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()

      await Promise.all(
        names
          .filter(name => name.startsWith('opr-images-') && name !== CACHE_NAME)
          .map(name => caches.delete(name))
      )

      await self.clients.claim()
    })()
  )
})

self.addEventListener('fetch', event => {
  const request = event.request

  if (
    request.method !== 'GET' ||
    request.destination !== 'image'
  ) {
    return
  }

  const url = new URL(request.url)

  if (url.origin === self.location.origin) {
    return
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME)

      const cached = await cache.match(request)

      if (cached) {
        return cached
      }

      try {
        const response = await fetch(request)

        if (response.ok || response.type === 'opaque') {
          try {
            await cache.put(request, response.clone())

            const keys = await cache.keys()

            if (keys.length > MAX_IMAGES) {
              const excess = keys.length - MAX_IMAGES

              await Promise.all(
                keys.slice(0, excess).map(key => cache.delete(key))
              )
            }
          } catch (error) {
            console.warn('Não foi possível armazenar imagem:', error)
          }
        }

        return response

      } catch {
        return Response.error()
      }
    })()
  )
})
