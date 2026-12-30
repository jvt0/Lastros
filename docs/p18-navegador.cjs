const { chromium } = require('playwright-core'),
  write = require('write-excel-file/node').default,
  fs = require('fs'),
  assert = require('node:assert/strict')
const data = JSON.parse(fs.readFileSync('src/importers/xlsx.fixture.json'))
const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'lastros-p18-')) + '/',
  x = dir + 'conta.xlsx'
console.log('Arquivos sintéticos em', dir)
;(async () => {
  await write(data, { sheet: 'Extrato Conta' }).toFile(x)
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/opt/google/chrome/chrome' })
  console.log('Chrome', b.version())
  const ctx = await b.newContext()
  const errors = []
  await ctx.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  )
  const p = await ctx.newPage()
  ctx.setDefaultTimeout(4500)
  const text = (s, page = p) => page.getByText(s, { exact: true })
  const upload = async (page) => {
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('http://127.0.0.1:4173')
    await text('Importar', page).click()
  }
  const files = (list, page = p) => page.locator('#file-upload').setInputFiles(list)
  const csv = (name, body) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(body) })
  const native = csv('nativo.csv', 'Data,Valor,Identificador,Descrição\n17/03/2025,-2.50,idABC,Exemplo')
  const generic = csv('outro.csv', 'Data;Descrição;Valor\n17/03/2025;Produto;-5,00')
  const log = async () => console.log((await p.locator('body').innerText()).slice(0, 1800))
  try {
    await upload(p)
    const book = { name: 'conta.xlsx', mimeType: 'application/octet-stream', buffer: fs.readFileSync(x) }
    const submit = 'Importar 21 lançamentos'
    const choose = async (page = p, newAccount = false) => {
      const select = page.locator('.fields select')
      await select.first().selectOption({ label: 'Banco Alfa' })
      await select.last().selectOption({ label: newAccount ? '+ Nova conta' : 'Principal' })
      if (newAccount) await page.getByLabel('Nome da conta').fill('Reserva')
    }
    const counts = async (page = p) =>
      page.evaluate(async () => {
        const db = await new Promise((r) => {
          indexedDB.databases().then(([d]) => {
            let q = indexedDB.open(d.name)
            q.onsuccess = () => r(q.result)
          })
        })
        const out = await Promise.all(
          ['files', 'transactions', 'institutions', 'accounts', 'templates'].map(
            (k) =>
              new Promise((r) => {
                const q = db.transaction(k).objectStore(k).count()
                q.onsuccess = () => r(q.result)
              }),
          ),
        )
        db.close()
        return out
      })
    // Um perfil limpo por largura. Não tocar no editor ao importar a planilha.
    for (const width of [320, 393, 768, 1440]) {
      const page = await b.newPage({ viewport: { width, height: 900 } })
      page.setDefaultTimeout(6000)
      await page.route('**/*', route =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
      const fits = async () => assert(await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth && !/undefined|NaN/.test(document.body.innerText)), String(width))
      await upload(page)
      await files(x, page)
      await text(submit, page).waitFor()
      assert.equal(await page.locator('.choice, #edit-head').count(), 0)
      assert.equal(await page.locator('.transactions').getByText('Loja Alfa').count(), 2)
      assert.match(await page.locator('dd.incoming').innerText(), /1\.380,50$/)
      assert.match(await page.locator('dd.outgoing').innerText(), /4\.610,08$/)
      await page.getByText(/6 intervalos conferidos/).waitFor()
      await page.getByLabel('Nome do banco').fill('Banco Alfa')
      await page.keyboard.press('Tab')
      assert(await page.getByLabel('Nome da conta').evaluate(el => el === document.activeElement))
      await page.keyboard.type('Principal')
      assert(await text(submit, page).isEnabled())
      await page.waitForTimeout(150)
      await fits()
      await page.screenshot({ path: dir + 'previa-' + width + '.png', fullPage: true })
      await text(submit, page).press('Enter')
      await text('Baixar backup', page).waitFor()
      await page.reload()
      await text('Importar', page).click()
      await page.getByText(/21 transações · 1 arquivo/).first().waitFor()
      await files(csv('data.csv', 'Data;Descrição;Valor;Tipo\n05/06/2026;Loja;-1,00;Saída'), page)
      await text('Como ler 05/06/2026?', page).waitFor()
      await fits()
      assert.equal(await page.locator('.choice').count(), 2)
      if (width === 393) await page.screenshot({ path: dir + 'pergunta-393.png', fullPage: true })
      await page.locator('.choice').first().press('Enter')
      await page.waitForSelector('#origin-heading:focus')
      await text('Revisar identificação', page).press('Enter')
      await page.waitForSelector('#edit-head:focus')
      await page.keyboard.press('Escape')
      await page.waitForSelector('#edit-toggle:focus')
      await text('Cancelar', page).click()
      await files(csv('invalida.csv', 'Data;Descrição;Valor\n29/02/2026;Loja;-1,00'), page)
      await page.locator('.notice.error').getByText(/Data inválida/).waitFor()
      assert(await text('Importar extrato', page).isDisabled())
      await fits()
      await page.close()
      console.log(width, 'importação direta, recarga, teclado, foco e erro OK')
    }
    const initial = await counts()
    const opening = [data[0], ['30/11/2026', 'Saldo Anterior', '', '', '20,00', ''],
      ['05/12/2026', 'Pix enviado', '03/12 11:47 Loja', '1', '-1,00', 'Saída']]
    await write(opening, { sheet: 'Extrato' }).toFile(dir + 'abertura.xlsx')
    await files(dir + 'abertura.xlsx')
    await text('Importar 1 lançamento').waitFor()
    assert.equal(await p.locator('.choice').count(), 0)
    assert.equal(await p.locator('.transactions time').getAttribute('datetime'), '2026-12-05')
    await text('Cancelar').click()
    for (const [name, body] of [
      ['inteiros', 'Data;Descrição;Valor;Tipo\n30/11/2026;Loja;-50;Saída'],
      ['dividido', 'Data;Descrição;Crédito;Débito\n05/05/2026;Loja;;10,50'],
      ['saldos', 'Data;Descrição;Valor\n30/11/2026;Saldo anterior;20,00\n05/12/2026;Loja;-10,50\n05/12/2026;Saldo;9,50'],
    ]) {
      await files(csv(name + '.csv', body))
      await text('Importar 1 lançamento').waitFor()
      assert.equal(await p.locator('.choice, #edit-head').count(), 0)
      await text('Cancelar').click()
      console.log(name, 'sem perguntas OK')
    }
    await files(csv('milhar.csv', 'Data;Descrição;Valor;Tipo\n30/11/2026;Loja;-1.234;Saída'))
    await p.locator('.choice').filter({ hasText: 'Sim, corresponde' }).press('Enter')
    await text('Importar 1 lançamento').waitFor()
    assert.match(await p.locator('dd.outgoing').innerText(), /1\.234,00$/)
    await text('Cancelar').click()
    assert.deepEqual(await counts(), initial)
    if (process.env.OPENPYXL_DIR) {
      const before = await counts()
      for (const name of ['simples', 'brl', 'ambiguo', 'dolar', 'ano']) {
        await files(require('node:path').join(process.env.OPENPYXL_DIR, name + '.xlsx'))
        if (name === 'ambiguo') {
          await p.getByText(/O valor -50 é uma entrada ou uma saída/).waitFor()
          await p.locator('button.choice').filter({ hasText: 'Entrada' }).click()
        }
        if (name === 'dolar' || name === 'ano') {
          await p.getByText(/Confira moeda, escala ou formato/).first().waitFor()
          await p.getByLabel('Nome do banco').fill('Banco Sintético')
          await p.getByLabel('Nome da conta').fill('Inválida')
          assert(await text('Importar extrato').isDisabled())
        } else {
          await text(name === 'simples' ? 'Importar 1 lançamento' : 'Importar 2 lançamentos').waitFor()
          if (name !== 'simples') {
            assert.match(await p.locator('dd.incoming').innerText(), /50,00$/)
            assert.match(await p.locator('dd.outgoing').innerText(), /100,00$/)
          }
        }
        await text('Cancelar').click()
        assert.deepEqual(await counts(), before)
        console.log(name, 'OK')
      }
    }
    await p.evaluate(() => {
      const orig = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (...args) {
        const req = orig.apply(this, args)
        if (this.name === 'files') {
          const end = performance.now() + 600
          const delay = () => {
            if (performance.now() < end) this.count().onsuccess = delay
            else window.done = true
          }
          delay()
        }
        return req
      }
    })
    // Solte os três arquivos em um único evento, com a escrita do primeiro ainda pendente.
    await p.locator('.drop-zone').evaluate(
      (zone, files) => {
        const transfer = new DataTransfer()
        for (const [name, encoded] of files)
          transfer.items.add(new File([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))], name))
        zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
      },
      [native, book, generic].map((f) => [f.name, f.buffer.toString('base64')]),
    )
    await p.waitForTimeout(250)
    assert.equal(await p.locator('.config').count(), 0)
    await text(submit).waitFor()
    assert(await p.evaluate(() => window.done))
    await p.getByLabel('Nome do banco').fill('Banco Alfa')
    await p.getByLabel('Nome da conta').fill('Principal')
    await text('Análises').click()
    await text('Importar').click()
    await text('Revisar identificação').press('Enter')
    await p.locator('#sign').selectOption('income')
    assert(await text('Aplicar ajustes').isDisabled())
    await p.keyboard.press('Escape')
    await text(submit).waitFor()
    for (const width of [320, 393, 768, 1440]) {
      await p.setViewportSize({ width, height: 900 })
      await p.waitForTimeout(100)
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width))
      await p.screenshot({ path: dir + width + '.png', fullPage: true })
    }
    // Falha na última tabela deve reverter também o novo banco e a nova conta.
    await p.evaluate(() => {
      const proto = IDBObjectStore.prototype
      for (const key of ['add', 'put']) {
        const original = proto[key]
        proto[key] = function (...args) {
          if (this.name === 'transactions' && !window.failedOnce) {
            window.failedOnce = true
            throw new Error('Falha sintética')
          }
          return original.apply(this, args)
        }
      }
    })
    await text(submit).click()
    await p.locator('#import-warning').waitFor()
    assert(await p.evaluate(() => window.failedOnce))
    assert.deepEqual(await counts(), [1, 1, 0, 0, 0])
    await text(submit).click()
    await text('outro.csv').waitFor()
    await text('Cancelar').click()
    assert.deepEqual(await counts(), [2, 22, 1, 1, 0])
    await p.reload()
    await text('Importar').click()
    await files({ ...book, name: 'renomeado.xlsx' })
    await choose()
    await text(submit).click()
    await p.locator('#import-warning').waitFor()
    await text('Cancelar').click()
    const backup = async () => {
      const dl = p.waitForEvent('download')
      await text('Baixar backup').click()
      const path = dir + 'backup.json'
      await (await dl).saveAs(path)
      return path
    }
    const path = await backup()
    const q = await ctx.newPage()
    await upload(q)
    await files(book, q)
    await choose(q, true)
    await files(book)
    await choose(p, true)
    await Promise.all([text(submit).click(), text(submit, q).click()])
    await Promise.race([p.locator('#import-warning').waitFor(), q.locator('#import-warning').waitFor()])
    assert.deepEqual(await counts(), [3, 43, 1, 2, 0])
    await p.reload()
    await text('Importar').click()
    await p.locator('input[accept*=json]').setInputFiles(path)
    await text('Confirmar restauração').click()
    await text('Backup restaurado com sucesso.').waitFor()
    assert.deepEqual(await counts(), [2, 22, 1, 1, 0])
    await q.reload()
    await text('Importar', q).click()
    await files({ ...book, name: 'coincide.xlsx' }, q)
    await choose(q)
    await p.locator('input[accept*=json]').setInputFiles(path)
    await text('Confirmar restauração').click()
    await p.locator('dialog[open]').waitFor({ state: 'hidden' })
    await q
      .getByText(/A base local mudou/)
      .first()
      .waitFor()
    console.log('fila, layout, concorrência e backup OK')
    const overlap = csv(
      'periodo.csv',
      'Data;Descrição;Valor\n' +
        data
          .slice(1)
          .filter((r) => r[5].trim())
          .map((r) => [r[0], r[1] + (r[2].trim() ? ' · ' + r[2] : ''), r[4]].join(';'))
          .join('\n'),
    )
    await files(overlap)
    await p.locator('button.choice').filter({ hasText: 'Saída' }).click()
    await choose()
    await text(submit).click()
    await text('Baixar backup').waitFor()
    await text('Revisar movimentações').first().click()
    await text('Confirmar sobreposição').click()
    await text('22 transações · 3 arquivos').waitFor()
    await text('Transações').first().click()
    await p.locator('tr').filter({ hasText: 'Pizzaria' }).locator('[aria-haspopup=dialog]').click()
    await p.locator('#category').fill('Refeições')
    await text('Salvar').click()
    await p.locator('tr').filter({ hasText: 'Pizzaria' }).getByText('Refeições').waitFor()
    await text('Análises').click()
    await p.screenshot({ path: dir + 'analise.png' })
    await text('Importar').click()
    await backup()
    await p.locator('input[accept*=json]').setInputFiles(path)
    await text('Confirmar restauração').click()
    await text('Backup restaurado com sucesso.').waitFor()
    await p.reload()
    await text('Importar').click()
    p.once('dialog', (d) => d.accept())
    await p.getByLabel('Remover conta.xlsx').click()
    await text('22 transações · 2 arquivos').waitFor()
    await text('Transações').first().click()
    await p.locator('tr').filter({ hasText: 'Pizzaria' }).getByText('Refeições').waitFor()
    const download = p.waitForEvent('download')
    await p.locator('.export-btn').click()
    const out = fs
      .readFileSync(await (await download).path(), 'utf8')
      .trim()
      .split('\n')
    assert.equal(out.length, 23)
    assert.equal(out.filter((l) => l.includes('Loja Alfa')).length, 2)
    assert(!out.some((l) => /saldo/i.test(l)))
    console.log('sobreposição e classificação OK')
    await text('Importar').click()
    const bad = structuredClone(data)
    bad[21][4] = '-57,28'
    await write(bad, { sheet: 'Extrato Conta' }).toFile(dir + 'erro.xlsx')
    await files(dir + 'erro.xlsx')
    await p
      .getByText(/Extrato Conta · E22/)
      .first()
      .waitFor()
    assert(await text('Importar extrato').isDisabled())
    await p.screenshot({ path: dir + 'erro.png', fullPage: true })
    await text('Cancelar').click()
    assert.deepEqual(await counts(), [2, 22, 1, 1, 0])
    await write([
      { sheet: 'Março', data },
      { sheet: 'Outra', data },
    ]).toFile(dir + 'duas.xlsx')
    await files(dir + 'duas.xlsx')
    await p.getByRole('button', { name: /Outra/ }).press('Enter')
    await text('Trocar aba').click()
    await p.getByRole('button', { name: /Março/ }).press('Enter')
    await text(submit).waitFor()
    await text('Cancelar').click()
    await files([{ ...book, name: 'inválido.xlsx', buffer: Buffer.from('texto') }, book, generic])
    await text(submit).waitFor()
    await p.locator('.import-feedback').filter({ hasText: 'inválido.xlsx' }).waitFor()
    await text('Pular arquivo').click()
    await text('outro.csv').waitFor()
    await text('Cancelar').click()
    assert.deepEqual(await counts(), [2, 22, 1, 1, 0])
    const big = [
      data[0],
      ...Array.from({ length: 10000 }, (_, i) => [
        '17/03/2025',
        'Pix enviado',
        'Exemplo ' + i,
        String(i),
        '-10,50',
        'Saída',
      ]),
    ]
    await write(big, { sheet: 'Grande' }).toFile(dir + 'grande.xlsx')
    await p.evaluate(() => {
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args)
          const now = performance.now()
          this.addEventListener('message', () => (window.duration = performance.now() - now))
        }
      }
    })
    const start = Date.now()
    await files(dir + 'grande.xlsx')
    await text('Importar 10000 lançamentos').waitFor({ timeout: 20000 })
    console.log('leitura', await p.evaluate(() => window.duration))
    console.log('10k até prévia', Date.now() - start)
    assert.deepEqual(errors, [])
  } catch (e) {
    await log()
    throw e
  } finally {
    await b.close()
  }
})()
