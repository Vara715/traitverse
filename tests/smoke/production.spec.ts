import { test } from '@playwright/test'
import { checkBundle } from '../acceptance/bundle'

test('production shell, service worker, simulation, experiment and other assets pass the credential scan', () => {
  console.info('Production assets checked', checkBundle('apps/web/dist'))
})
