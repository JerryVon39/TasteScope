import { buildRecap } from './recap-data.js'
import { esc } from './report.js'

export function openRecap(state, onExport, onShare) {
  const dialog = document.getElementById('recapDialog')
  if (dialog.open) return
  const opener = document.activeElement
  const chapters = buildRecap(state)
  const stage = document.getElementById('recapStage')
  const picker = document.getElementById('recapChapter')
  const indicator = document.getElementById('recapPosition')
  const progress = document.getElementById('recapProgress')
  const previous = document.getElementById('recapPrevious')
  const next = document.getElementById('recapNext')
  const answers = new Map()
  const touchEvents = new AbortController()
  const touchOptions = { passive: true, signal: touchEvents.signal }
  let index = 0
  let touch
  let exporting = false

  dialog.dataset.platform = state.platform
  dialog.dataset.motion = state.lightCharts ? 'off' : 'on'
  progress.max = chapters.length
  picker.replaceChildren(...chapters.map((chapter, i) => new Option(chapter.label, String(i))))

  function quizContent(quiz) {
    return `<form id="recapQuiz" class="recap-quiz">
      <fieldset><legend>${esc(quiz.prompt)}</legend>
        <div class="recap-options">${quiz.options
          .map(
            (choice, i) =>
              `<label class="recap-option"><input type="radio" name="recapAnswer" value="${i}" required><span>${esc(choice)}</span></label>`,
          )
          .join('')}</div>
      </fieldset>
      <div class="recap-actions"><button id="recapReveal" type="submit" class="primary" disabled>揭晓答案</button>
        <button id="recapSkip" type="button">跳过并查看答案</button></div>
    </form>`
  }

  function factsContent(chapter, choice) {
    const feedback = chapter.quiz
      ? `<div id="recapFeedback" class="recap-feedback" tabindex="-1">
      <strong>${choice === chapter.quiz.answer ? '猜对了' : '正确答案是 ' + esc(chapter.quiz.options[chapter.quiz.answer])}</strong>
      <p>${esc(chapter.quiz.evidence)}</p></div>`
      : ''
    return `${feedback}
      ${chapter.value ? `<p class="recap-value">${esc(chapter.value)}</p>` : ''}
      ${chapter.note && chapter.note !== chapter.quiz?.evidence ? `<p class="recap-note">${esc(chapter.note)}</p>` : ''}
      ${
        chapter.bars?.length
          ? `<ul class="recap-bars">${chapter.bars
              .map(
                (bar) =>
                  `<li><div><span>${esc(bar.label)}</span><strong>${esc(bar.value)}</strong></div>
          <progress max="1" value="${Math.min(1, Math.max(0, bar.ratio))}" aria-label="${esc(bar.label)}"></progress>
          ${bar.detail ? `<small>${esc(bar.detail)}</small>` : ''}</li>`,
              )
              .join('')}</ul>`
          : ''
      }
      ${
        chapter.facts?.length
          ? `<dl class="recap-facts">${chapter.facts
              .map(([term, value]) => `<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`)
              .join('')}</dl>`
          : ''
      }
      ${
        chapter.export
          ? `<div class="recap-actions"><button id="recapExport" class="primary" type="button">预览导出</button>
        <button id="recapShare" class="border" type="button">制作分享海报</button>
        <button id="recapReturn" type="button">返回详细报告</button></div>`
          : ''
      }`
  }

  function draw(focus = 'title') {
    const chapter = chapters[index]
    const isQuestion = Boolean(chapter.quiz && !answers.has(chapter.key))
    const choice = answers.get(chapter.key)
    stage.innerHTML = `<article class="recap-slide">
      <h3 id="recapSlideTitle" tabindex="-1">${esc(chapter.title)}</h3>
      ${isQuestion ? quizContent(chapter.quiz) : factsContent(chapter, choice)}
    </article>`
    stage.scrollTop = 0
    picker.value = String(index)
    indicator.textContent = `第 ${index + 1} / ${chapters.length} 章 · ${chapter.label}`
    progress.value = index + 1
    previous.disabled = index === 0
    next.textContent = index === chapters.length - 1 ? '返回详细报告' : '下一章'

    const quiz = document.getElementById('recapQuiz')
    if (quiz) {
      const reveal = document.getElementById('recapReveal')
      quiz.onchange = () => {
        reveal.disabled = false
      }
      quiz.onsubmit = (event) => {
        event.preventDefault()
        const chosen = new FormData(quiz).get('recapAnswer')
        if (chosen == null) return
        answers.set(chapter.key, Number(chosen))
        draw('feedback')
      }
      document.getElementById('recapSkip').onclick = () => {
        answers.set(chapter.key, null)
        draw('feedback')
      }
    }
    for (const [id, action] of [
      ['recapExport', onExport],
      ['recapShare', onShare],
    ]) {
      const button = document.getElementById(id)
      if (!button) continue
      button.onclick = () => {
        exporting = true
        dialog.close()
        // Open the export dialog after the native modal has restored focus.
        requestAnimationFrame(action)
      }
    }
    const returnButton = document.getElementById('recapReturn')
    if (returnButton) returnButton.onclick = () => dialog.close()
    document
      .getElementById(focus === 'feedback' ? 'recapFeedback' : 'recapSlideTitle')
      ?.focus({ preventScroll: true })
  }

  function go(destination) {
    const target = Math.max(0, Math.min(chapters.length - 1, destination))
    if (target === index) return
    stage.dataset.direction = target < index ? 'backward' : 'forward'
    index = target
    draw()
  }

  previous.onclick = () => go(index - 1)
  next.onclick = () => {
    if (index === chapters.length - 1) dialog.close()
    else go(index + 1)
  }
  picker.onchange = () => go(Number(picker.value))
  dialog.onkeydown = (event) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.target.closest('input, select, textarea, [contenteditable]')
    )
      return
    const destinations = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: chapters.length - 1,
    }
    if (Object.hasOwn(destinations, event.key)) {
      event.preventDefault()
      go(destinations[event.key])
    }
  }

  stage.addEventListener(
    'touchstart',
    (event) => {
      touch = null
      if (event.touches.length !== 1 || event.target.closest('button, a, input, label, select')) return
      const start = event.touches[0]
      touch = { id: start.identifier, x: start.clientX, y: start.clientY }
    },
    touchOptions,
  )
  stage.addEventListener(
    'touchend',
    (event) => {
      if (!touch) return
      const end = Array.from(event.changedTouches).find((point) => point.identifier === touch.id)
      const start = touch
      touch = null
      if (!end || event.touches.length) return
      const horizontal = end.clientX - start.x
      const vertical = end.clientY - start.y
      if (Math.abs(horizontal) >= 54 && Math.abs(horizontal) > Math.abs(vertical) * 1.4)
        go(index + (horizontal < 0 ? 1 : -1))
    },
    touchOptions,
  )
  stage.addEventListener(
    'touchcancel',
    () => {
      touch = null
    },
    touchOptions,
  )
  dialog.onclose = () => {
    touchEvents.abort()
    touch = null
    stage.replaceChildren()
    if (!exporting && opener?.isConnected) opener.focus({ preventScroll: true })
  }
  stage.dataset.direction = 'forward'
  dialog.showModal()
  draw()
}
