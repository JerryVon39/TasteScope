import { badgeHighlights } from './achievements.js'
import { loadCover } from './chart-canvas.js'
import { download } from './report.js'
import { drawShare, sharePlatforms, shareSizes } from './share-card.js'
import { hours, states, steamScopes } from './stats.js'

const $ = (id) => document.getElementById(id)
const platforms = Object.keys(sharePlatforms)

function makeSource(state) {
  if (!state?.stats || (state.platform === 'bangumi' && state.data.total === null)) return null
  const { platform, data, demo, stats } = state
  const steam = platform === 'steam'
  const recent = steam && stats.scopedGames == null
  const catalog = steam
    ? (stats.scopedGames ?? stats.scopedRecent ?? [])
    : [...stats.scopedItems].sort((a, b) => b.rate - a.rate)
  const scope = steam ? steamScopes[state.steamScope] : states[state.scope]
  const partial = steam ? stats.scopedGames == null || !data.complete : !data.complete
  const order = steam ? (recent ? [2, 0, 1] : [1, 0, 2]) : [0, 1, 2]
  const works = new Map()
  for (const item of catalog) {
    const validId = steam
      ? Number.isSafeInteger(item.id) && item.id > 0
      : /^[1-9]\d{0,15}$/.test(item.id)
    if (!item.title || !validId || works.has(item.id)) continue
    const playtime = recent ? item.recent : item.minutes
    const detail = steam
      ? `${recent ? '近两周' : '累计'} ${hours(playtime)}`
      : item.rate > 0
        ? `个人评分 ${item.rate} / 10`
        : states[item.type] || '动画'
    works.set(item.id, {
      id: item.id,
      title: item.title,
      detail,
      image:
        item.poster ||
        item.cover ||
        data.posterCovers?.[item.id] ||
        (steam
          ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${item.id}/header.jpg`
          : ''),
    })
  }
  return {
    platform,
    name: data.name,
    avatar: data.avatar,
    demo,
    scope: `${steam ? '统计范围' : '评分范围'} · ${scope}${partial ? ' · 部分数据' : ''}`,
    metrics: order.map((index) => stats.metrics[index].slice(0, 2)),
    title: state.achievements?.title || '',
    badges: badgeHighlights(state).map((badge) => badge.name),
    works,
  }
}

export function openShare(available, current = null) {
  const dialog = $('shareDialog')
  if (dialog.open) return
  const sources = new Map(
    platforms
      .map((platform) => [platform, makeSource(available[platform])])
      .filter(([, source]) => source),
  )
  if (current && !sources.has(current)) return

  const canvas = $('shareCanvas')
  const preview = $('sharePreview')
  const caption = $('shareCaption')
  const downloadButton = $('shareDownload')
  const nativeButton = $('shareNative')
  const native = typeof navigator.share === 'function' && typeof navigator.canShare === 'function'
  nativeButton.hidden = true
  let preparedFile
  let background
  let backdropRevision = 0
  let backdropPending = false
  let maxWorks = 2
  const notice = $('shareStatus')
  const chooser = $('shareWorkPlatform')
  const search = $('shareSearch')
  const workList = $('shareWorkList')
  const images = new Map()
  const standardWorks = new Map(
    Array.from(sources, ([platform, source]) => {
      const first = source.works.keys().next().value
      return [platform, new Set(first === undefined ? [] : [first])]
    }),
  )
  const gridWorks = new Map(
    Array.from(sources, ([platform, source]) => [
      platform,
      new Set(Array.from(source.works.keys()).slice(0, 9)),
    ]),
  )
  let selectedWorks = standardWorks
  let model
  let pending
  let imageKey = '[]'
  let drawing = 0
  let saving = false

  $('shareTitle').textContent = current ? '分享海报' : '综合名片'
  $('shareSize').value = current ? 'square' : 'landscape'
  $('shareTheme').value = 'night'
  $('shareGrid').checked = false
  $('shareFill').hidden = true
  $('shareBackdrop').value = 'plain'
  $('sharePhoto').hidden = $('sharePhotoHint').hidden = true
  $('sharePhoto').value = ''
  $('shareCustomAccent').checked = false
  $('shareAccent').value = '#a5bdff'
  $('shareAnonymous').checked = true
  $('shareAwards').checked = true
  $('shareArt').checked = false
  $('shareSignature').value = ''
  $('shareQR').checked = false
  search.value = ''

  for (const platform of platforms) {
    const source = sources.get(platform)
    const control = $('share-' + platform)
    control.checked = Boolean(source && platform === current)
    control.disabled = !source
    $('share-' + platform + '-detail').textContent = source
      ? source.demo
        ? '公开示例'
        : '当前报告'
      : '请先打开该平台的报告'
  }

  function selection() {
    return platforms.filter((platform) => $('share-' + platform).checked)
  }

  function showWorks() {
    workList.replaceChildren()
    const source = sources.get(chooser.value)
    if (!source) return
    const picked = selectedWorks.get(source.platform)
    const query = search.value.trim().toLocaleLowerCase()
    const candidates = Array.from(picked, (id) => source.works.get(id))
    let found = 0
    for (const work of source.works.values()) {
      if (picked.has(work.id) || (query && !work.title.toLocaleLowerCase().includes(query))) continue
      candidates.push(work)
      if (++found === 8) break
    }
    $('shareWorkStatus').textContent = source.works.size
      ? `已选 ${picked.size} / ${maxWorks} 部${query && !found ? ' · 没有其他匹配作品' : ''}`
      : '当前范围暂无可选作品'
    for (const work of candidates) {
      const button = document.createElement('button')
      const chosen = picked.has(work.id)
      button.type = 'button'
      button.dataset.work = work.id
      button.disabled = !chosen && picked.size >= maxWorks
      button.setAttribute('aria-pressed', String(chosen))
      button.textContent = work.title
      button.onclick = () => {
        if (chosen) picked.delete(work.id)
        else if (picked.size < maxWorks) picked.add(work.id)
        showWorks()
        const updated = workList.querySelector(`[data-work="${work.id}"]`)
        const focus = updated && !updated.disabled ? updated : search
        focus.focus({ preventScroll: true })
        refresh()
      }
      workList.append(button)
    }
  }

  function refreshWorkPicker() {
    const previous = chooser.value
    const active = selection()
    chooser.replaceChildren(...active.map((platform) => new Option(sharePlatforms[platform], platform)))
    if (active.includes(previous)) chooser.value = previous
    else search.value = ''
    $('shareWorks').hidden = !active.length
    showWorks()
  }

  function paint() {
    nativeButton.hidden = true
    preparedFile = null
    if (model.reports.length) drawShare(canvas, model, images)
    else canvas.width = 1
    if (native && model.reports.length && !pending && !backdropPending) {
      const version = drawing
      canvas.toBlob((blob) => {
        if (!blob || version !== drawing || !dialog.open) return
        const file = new File([blob], 'TasteScope.png', { type: 'image/png' })
        try {
          if (!navigator.canShare({ files: [file] })) return
        } catch {
          return
        }
        preparedFile = file
        nativeButton.hidden = false
      })
    }
  }

  function refresh() {
    drawing++
    saving = false
    const anonymous = $('shareAnonymous').checked
    const art = $('shareArt').checked
    const grid = $('shareGrid').checked
    const awards = $('shareAwards').checked
    $('shareNamed').hidden = anonymous
    $('shareAccent').disabled = !$('shareCustomAccent').checked
    const reports = selection().map((platform) => {
      const source = sources.get(platform)
      const works = Array.from(selectedWorks.get(platform), (id) => {
        const { title, detail, image } = source.works.get(id)
        return { title, detail, image: art ? image : '' }
      })
      return {
        platform,
        name: anonymous ? '' : source.name,
        avatar: !grid && !anonymous && art ? source.avatar : '',
        demo: source.demo,
        scope: source.scope,
        metrics: source.metrics,
        title: awards ? source.title : '',
        badges: awards ? source.badges : [],
        works,
      }
    })
    model = {
      reports,
      grid,
      background,
      size: $('shareSize').value,
      theme: $('shareTheme').value,
      accent: $('shareCustomAccent').checked ? $('shareAccent').value : '',
      qr: !anonymous && $('shareQR').checked,
      signature: anonymous ? '' : $('shareSignature').value.trim(),
    }
    const sourcesToLoad = [
      ...new Set(
        reports
          .flatMap((report) => [report.avatar, ...report.works.map((work) => work.image)])
          .filter(Boolean),
      ),
    ].sort()
    const key = JSON.stringify(sourcesToLoad)
    if (key !== imageKey) {
      pending?.abort()
      pending = null
      imageKey = key
      const missing = sourcesToLoad.filter((source) => !images.has(source))
      if (missing.length) {
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
        pending = controller
        const queue = missing.values()
        const loaded = []
        async function collect() {
          for (const source of queue) {
            if (signal.aborted) break
            const image = await loadCover(source, signal)
            if (controller.signal.aborted) image?.close?.()
            else loaded.push([source, image])
          }
        }
        Promise.all(Array.from({ length: Math.min(4, missing.length) }, collect)).then(() => {
          if (pending !== controller || controller.signal.aborted || !dialog.open) {
            for (const [, image] of loaded) image?.close?.()
            return
          }
          for (const [source, image] of loaded) {
            if (image) images.set(source, image)
          }
          pending = null
          paint()
          downloadButton.disabled = saving || backdropPending
          notice.textContent = missing.some((source) => !images.has(source))
            ? '部分图片不可用，已保留文字。'
            : ''
        })
      }
    }

    preview.dataset.size = model.size
    canvas.hidden = !reports.length
    $('shareEmpty').hidden = Boolean(reports.length)
    downloadButton.disabled = !reports.length || !!pending || backdropPending
    const missingImage = sourcesToLoad.some((source) => !images.has(source))
    notice.textContent =
      pending || backdropPending
        ? '正在读取选中的图片…'
        : missingImage
          ? '部分图片不可用，已保留文字。'
          : ''
    const size = shareSizes[model.size].join(' × ')
    const labels = reports.map((report) => sharePlatforms[report.platform]).join(' × ')
    caption.textContent = reports.length
      ? `${labels} · ${size} · ${anonymous ? '匿名' : '显示身份'}`
      : ''
    canvas.setAttribute(
      'aria-label',
      reports
        .map((report) => {
          const metrics = report.metrics.map(([label, value]) => `${label} ${value}`).join('，')
          const works = report.works.map((work) => work.title).join('、')
          return [
            sharePlatforms[report.platform],
            report.name,
            report.scope,
            metrics,
            report.title,
            works,
          ]
            .filter(Boolean)
            .join('。')
        })
        .join('。'),
    )
    paint()
  }

  function updateLayout() {
    const active = selection()
    $('shareGrid').disabled = active.length !== 1
    if (active.length !== 1) $('shareGrid').checked = false
    const grid = $('shareGrid').checked
    $('shareFill').hidden = !grid
    $('shareAwards').disabled = grid
    selectedWorks = grid ? gridWorks : standardWorks
    maxWorks = grid ? 9 : 2
    refreshWorkPicker()
    refresh()
  }
  $('shareGrid').onchange = updateLayout
  $('shareFill').onclick = () => {
    const picked = selectedWorks.get(chooser.value)
    for (const id of sources.get(chooser.value).works.keys()) {
      if (picked.size >= 9) break
      picked.add(id)
    }
    showWorks()
    refresh()
  }
  async function setBackground() {
    const version = ++backdropRevision
    const choice = $('shareBackdrop').value
    const photo = $('sharePhoto')
    photo.hidden = $('sharePhotoHint').hidden = choice !== 'local'
    if (choice !== 'local') photo.value = ''
    background?.close?.()
    background = null
    backdropPending = choice !== 'plain' && (choice !== 'local' || Boolean(photo.files[0]))
    refresh()
    if (!backdropPending) return
    try {
      let file
      if (choice === 'local') file = photo.files[0]
      else {
        const name = choice === 'coast' ? 'last-train' : 'sky-island'
        const response = await fetch(new URL('../art/' + name + '.webp', import.meta.url), {
          credentials: 'omit',
        })
        if (!response.ok) throw Error()
        file = await response.blob()
      }
      const mime = file.type.split(';')[0].trim().toLowerCase()
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime) || file.size > 8 * 1024 * 1024)
        throw Error()
      const bitmap = await createImageBitmap(file)
      if (version !== backdropRevision || !dialog.open) return bitmap.close()
      background = bitmap
      backdropPending = false
      refresh()
    } catch {
      if (version !== backdropRevision || !dialog.open) return
      backdropPending = false
      refresh()
      notice.textContent = '背景不可用，已保留纯色。请选择 8 MiB 以内的 PNG、JPEG 或 WebP。'
    }
  }
  $('shareBackdrop').onchange = $('sharePhoto').onchange = setBackground
  nativeButton.onclick = async () => {
    if (!preparedFile || pending || backdropPending) return
    const file = preparedFile
    try {
      await navigator.share({ files: [file] })
    } catch (error) {
      if (error.name !== 'AbortError' && file === preparedFile)
        notice.textContent = '系统分享不可用，请下载 PNG 后分享。'
    }
  }
  for (const platform of platforms) {
    $('share-' + platform).onchange = () => {
      updateLayout()
    }
  }
  chooser.onchange = () => {
    search.value = ''
    showWorks()
  }
  search.oninput = showWorks
  for (const id of [
    'shareSize',
    'shareTheme',
    'shareAnonymous',
    'shareAwards',
    'shareArt',
    'shareCustomAccent',
    'shareQR',
  ])
    $(id).onchange = refresh
  $('shareAccent').oninput = $('shareSignature').oninput = refresh

  downloadButton.onclick = () => {
    if (downloadButton.disabled) return
    saving = true
    downloadButton.disabled = true
    const version = drawing
    const finish = (blob) => {
      if (drawing !== version || !dialog.open) return
      saving = false
      downloadButton.disabled = false
      if (blob) download(blob, { platform: 'TasteScope', report: { name: 'share-card' } }, 'png')
      else notice.textContent = '暂时无法生成 PNG，请重试。'
    }
    try {
      canvas.toBlob(finish, 'image/png')
    } catch {
      finish(null)
    }
  }

  dialog.onclose = () => {
    drawing++
    backdropRevision++
    background?.close?.()
    preparedFile = null
    $('shareJump').onclick = null
    nativeButton.onclick = $('shareGrid').onchange = $('shareFill').onclick = null
    $('shareBackdrop').onchange = $('sharePhoto').onchange = null
    $('sharePhoto').value = ''
    pending?.abort()
    for (const image of images.values()) image.close?.()
    images.clear()
    for (const platform of platforms) $('share-' + platform).onchange = null
    for (const id of [
      'shareSize',
      'shareTheme',
      'shareAnonymous',
      'shareAwards',
      'shareArt',
      'shareCustomAccent',
      'shareQR',
    ])
      $(id).onchange = null
    downloadButton.onclick = chooser.onchange = search.oninput = null
    $('shareAccent').oninput = $('shareSignature').oninput = null
    $('shareSignature').value = ''
    canvas.width = 1
    canvas.height = 1
    canvas.removeAttribute('aria-label')
    workList.replaceChildren()
    dialog.onclose = null
  }

  $('shareJump').onclick = () => {
    preview.scrollIntoView({ block: 'start' })
    preview.tabIndex = -1
    preview.focus({ preventScroll: true })
  }
  dialog.showModal()
  updateLayout()
}
