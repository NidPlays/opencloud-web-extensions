import { useGettext } from 'vue3-gettext'
import translations from '../l10n/translations.json'
import { defineWebApplication } from '@opencloud-eu/web-pkg'
import { useExtensions } from './composables/useExtensions'

export interface UnzipConfig {
  maxSizeMB?: number
}

const DEFAULT_MAX_SIZE_MB = 1024 // 1GB default

export default defineWebApplication({
  setup({ applicationConfig }) {
    const { $gettext } = useGettext()

    // Parse configuration with defaults
    const config: UnzipConfig = applicationConfig || {}
    const maxSizeMB = config.maxSizeMB ?? DEFAULT_MAX_SIZE_MB

    const extensions = useExtensions(maxSizeMB)

    return {
      appInfo: {
        name: $gettext('Unzip'),
        id: 'unzip'
      },
      translations,
      extensions
    }
  }
})
