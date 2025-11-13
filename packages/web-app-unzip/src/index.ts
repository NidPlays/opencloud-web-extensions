import { useGettext } from 'vue3-gettext'
import translations from '../l10n/translations.json'
import { defineWebApplication } from '@opencloud-eu/web-pkg'
import { useExtensions } from './composables/useExtensions'

const DEFAULT_MAX_SIZE_MB = 1024 // 1GB default

export default defineWebApplication({
  setup({ applicationConfig }) {
    const { $gettext } = useGettext()

    const maxSizeMB = applicationConfig?.maxSizeMB ?? DEFAULT_MAX_SIZE_MB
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
