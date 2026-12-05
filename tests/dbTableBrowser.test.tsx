// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { TableBrowser } from '../src/renderer/src/components/databases/TableBrowser'
import type { DbConnectConfig } from '../src/shared/db'
import type { BrowseRequest, BrowseResult, DbTableInfo, RowChange } from '../src/shared/dbBrowse'

/**
 * The Data view, rendered: the part of the database screen meant for people
 * who do not write SQL. What it must never do is write a row the person did
 * not review, or page away from changes they have not saved.
 */

const CFG: DbConnectConfig = { id: 'pg-1', kind: 'postgres', host: 'db.example.internal', port: 5432, username: 'ops', database: 'shop' }

const ORDERS: DbTableInfo = {
  ok: true,
  table: { schema: 'public', name: 'orders' },
  kind: 'table',
  rowEstimate: 1200,
  columns: [
    { name: 'id', type: 'integer', nullable: false, pk: true, generated: true },
    { name: 'customer_id', type: 'integer', nullable: true, pk: false, references: { schema: 'public', table: 'customers', column: 'id' } },
    { name: 'status', type: 'text', nullable: true, pk: false }
  ]
}

const ROWS = [
  [1, 7, 'paid'],
  [2, 9, 'open']
]

function stub(info: DbTableInfo = ORDERS): {
  browse: ReturnType<typeof vi.fn>
  apply: ReturnType<typeof vi.fn>
} {
  const browse = vi.fn(
    async (_cfg: DbConnectConfig, req: BrowseRequest): Promise<BrowseResult> => ({
      ok: true,
      columns: ['id', 'customer_id', 'status'],
      rows: req.filters?.length ? ROWS.filter((r) => r[2] === req.filters![0].value) : ROWS,
      hasMore: true,
      sql: 'SELECT * FROM "public"."orders" ORDER BY "id" LIMIT 101',
      elapsedMs: 4
    })
  )
  const apply = vi.fn(async (_cfg: DbConnectConfig, _t: unknown, changes: RowChange[]) => ({ ok: true, applied: changes.length }))
  stubBridge({
    db: {
      describe: async () => info,
      browse,
      count: async () => ({ ok: true, count: 2 }),
      apply,
      exportRows: async () => ({ ok: true, path: '/tmp/orders.csv' })
    }
  })
  return { browse, apply }
}

const unlocked = <T,>(run: () => Promise<T>): Promise<T> => run()

function mount(onOpenTable = vi.fn()): ReturnType<typeof render> {
  return render(
    <div style={{ height: 600 }}>
      <TableBrowser cfg={CFG} kind="postgres" table={{ name: 'orders' }} unlocked={unlocked} onOpenTable={onOpenTable} onOpenQuery={vi.fn()} />
    </div>
  )
}

describe('the Data view', () => {
  it('shows the rows of the table that was clicked, with its columns', async () => {
    stub()
    mount()
    expect(await screen.findByText('paid')).toBeTruthy()
    expect(screen.getByText('open')).toBeTruthy()
    expect(screen.getByText('customer_id')).toBeTruthy()
    expect(screen.getByText('Rows 1–2')).toBeTruthy()
    // The estimate is offered before anyone pays for a count.
    expect(screen.getByRole('button', { name: 'About 1,200 rows' })).toBeTruthy()
  })

  it('filters by a column picked from a list, with no SQL typed', async () => {
    const { browse } = stub()
    mount()
    await screen.findByText('paid')
    await userEvent.click(screen.getByRole('button', { name: /Filter/ }))
    await userEvent.selectOptions(screen.getByLabelText('Column'), 'status')
    await userEvent.selectOptions(screen.getByLabelText('Condition'), 'eq')
    await userEvent.type(screen.getByLabelText('Value'), 'open{Enter}')
    await waitFor(() =>
      expect(browse).toHaveBeenLastCalledWith(CFG, expect.objectContaining({ filters: [{ column: 'status', op: 'eq', value: 'open' }], offset: 0 }))
    )
    await waitFor(() => expect(screen.queryByText('paid')).toBeNull())
  })

  it('saves a changed cell only after the statement has been shown, and by key', async () => {
    const { apply, browse } = stub()
    mount()
    await userEvent.dblClick(await screen.findByText('open'))
    const input = screen.getByLabelText('Change status')
    await userEvent.clear(input)
    await userEvent.type(input, 'shipped{Enter}')
    expect(apply).not.toHaveBeenCalled()
    expect(screen.getByText('1 unsaved change')).toBeTruthy()

    // Paging away would lose the change, so it cannot be done.
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true)

    await userEvent.click(screen.getByRole('button', { name: 'Review and save' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(`UPDATE "public"."orders" SET "status" = 'shipped' WHERE "id" = 2;`)).toBeTruthy()
    const before = browse.mock.calls.length
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
    expect(apply.mock.calls[0][2]).toEqual([{ type: 'update', key: { id: 2 }, set: { status: 'shipped' } }])
    // And the rows are read again, so what is on screen is what was saved.
    await waitFor(() => expect(browse.mock.calls.length).toBeGreaterThan(before))
    expect(screen.queryByText('1 unsaved change')).toBeNull()
  })

  it('forgets a change that is set back to what it was', async () => {
    stub()
    mount()
    await userEvent.dblClick(await screen.findByText('paid'))
    const input = screen.getByLabelText('Change status')
    await userEvent.clear(input)
    await userEvent.type(input, 'refunded{Enter}')
    expect(screen.getByText('1 unsaved change')).toBeTruthy()
    await userEvent.dblClick(screen.getByText('refunded'))
    const again = screen.getByLabelText('Change status')
    await userEvent.clear(again)
    await userEvent.type(again, 'paid{Enter}')
    expect(screen.queryByText('1 unsaved change')).toBeNull()
  })

  it('will not edit a view, and says why', async () => {
    stub({ ...ORDERS, kind: 'view' })
    mount()
    await screen.findByText('paid')
    expect(screen.getByText('Read only')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Add row/ })).toBeNull()
    await userEvent.dblClick(screen.getByText('paid'))
    expect(screen.queryByLabelText('Change status')).toBeNull()
  })

  it('follows a foreign key to the row it points at', async () => {
    stub()
    const onOpenTable = vi.fn()
    mount(onOpenTable)
    await screen.findByText('paid')
    await userEvent.click(screen.getAllByTitle('Go to the row in customers')[0])
    expect(onOpenTable).toHaveBeenCalledWith({ schema: 'public', name: 'customers' }, [{ column: 'id', op: 'eq', value: '7' }])
  })

  it('shows the structure: types, the key and where foreign keys lead', async () => {
    stub()
    mount()
    await screen.findByText('paid')
    await userEvent.click(screen.getByRole('tab', { name: /Structure/ }))
    expect(screen.getByText('3 columns · About 1,200 rows')).toBeTruthy()
    expect(screen.getByRole('button', { name: /customers\.id/ })).toBeTruthy()
  })
})
