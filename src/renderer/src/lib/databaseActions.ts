import { useApp } from '../store/app'
import { confirmAction } from '../store/confirm'
import { toast } from '../store/toast'
import { t } from './i18n'

/**
 * Delete saved database connections, with their stored passwords, after one
 * question that names them. The databases themselves are not touched: this is
 * PMF Ops forgetting how to reach them.
 */
export async function deleteDatabasesConfirmed(list: { id: string; name: string }[]): Promise<boolean> {
  if (list.length === 0) return false
  const ok = await confirmAction({
    title:
      list.length === 1
        ? t('databases.confirmDelete.titleOne', { name: list[0].name })
        : t('databases.confirmDelete.titleMany', { count: list.length }),
    message: t('databases.confirmDelete.body'),
    items: list.length > 1 ? list.map((d) => d.name) : undefined,
    confirmLabel: list.length === 1 ? t('common.delete') : t('databases.bulk.delete', { count: list.length })
  })
  if (!ok) return false
  const { deleteDatabase } = useApp.getState()
  for (const d of list) {
    deleteDatabase(d.id)
    void window.pmfOps?.secrets.delete(d.id)
  }
  toast(list.length === 1 ? t('databases.deleted', { name: list[0].name }) : t('databases.bulk.deleted', { count: list.length }))
  return true
}
