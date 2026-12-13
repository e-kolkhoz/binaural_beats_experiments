export function initScienceModal(): void {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'scienceModal';
  modal.hidden = true;
  modal.innerHTML = `
    <article class="modal" role="dialog" aria-modal="true" aria-labelledby="scienceTitle">
      <button class="modal-close" type="button" aria-label="Закрыть">×</button>
      <h2 id="scienceTitle">О методе и доказательной базе</h2>
      <section>
        <h3>Что измеряет детектор</h3>
        <p>После полосовой фильтрации несущей (устойчивый каскад секций второго порядка Butterworth SOS) инструмент строит два демодулированных сигнала: кросс-демодуляцию <strong>BB + AM = L·R</strong> и авто-демодуляцию <strong>AM = (L²+R²)/2</strong>. Перемножение каналов переносит разностную частоту бинауральных биений <code>|fL−fR|</code> в низкочастотную область. Авто-канал показывает физическую модуляцию громкости в самих каналах.</p>
        <p>Опциональный фазовый канал строит аналитические сигналы Гильберта <code>zL</code> и <code>zR</code> и вычисляет нормированное кросс-произведение <code>Re(zL zR*)/(|zL||zR|+ε)</code>. Амплитудные огибающие сокращаются, поэтому остаётся преимущественно межканальное фазовое биение.</p>
        <p><strong>BB</strong> — разные несущие в ушах; <strong>AM</strong> — явная модуляция огибающей; <strong>MB</strong> — монауральные биения; изохронные клики — периодические импульсы. С точки зрения огибающей MB и клики проявляются как AM.</p>
      </section>
      <section>
        <h3>Что говорит наука (срез 2023–2026)</h3>
        <ul>
          <li><strong>ЭЭГ-синхронизация противоречива.</strong> Обзор PLOS ONE 2023 (14 исследований): только 5 подтвердили гипотезу синхронизации, остальные дали противоречивые или нулевые результаты.</li>
          <li><strong>40 Гц, память и внимание.</strong> Мета-анализ Basu 2023 показал умеренный суммарный эффект, но двойное слепое РКИ Borges 2023 не нашло значимого эффекта 40 Гц BB ни на рабочую память, ни на спектр ЭЭГ.</li>
          <li><strong>Тревожность и боль.</strong> Мета-анализы 2024 года дают позитивные сигналы, но с высокой гетерогенностью и низким качеством доказательств по GRADE.</li>
          <li><strong>Сон.</strong> РКИ 2024 и мета-анализ 2025 сообщают улучшение субъективного сна и симптомов бессонницы, однако выборки пока малы.</li>
        </ul>
        <p>Инструмент точно анализирует физику аудиосигнала — наличие, частоту и тип модуляции, — но не доказывает нейрофизиологический или терапевтический эффект трека. <strong>BW Detector не является медицинским изделием.</strong></p>
      </section>
      <section>
        <h3>Материалы автора</h3>
        <p class="modal-links">
          <a href="https://boosty.to/e-kolkhoz/posts/5557f221-296b-405c-a151-3e2e8d9d2e16" target="_blank" rel="noopener noreferrer">Гигапост про бинауральные биения</a>
          <a href="https://boosty.to/e-kolkhoz/posts/23ce766e-9d7d-4e67-be39-00366b7f110f" target="_blank" rel="noopener noreferrer">Мини-лекция про эффективность бинауралки</a>
          <a href="https://boosty.to/e-kolkhoz" target="_blank" rel="noopener noreferrer">Блог автора на Boosty</a>
          <a href="https://t.me/e_kolkhoz" target="_blank" rel="noopener noreferrer">Telegram-канал</a>
        </p>
      </section>
    </article>`;
  document.body.appendChild(modal);

  const open = () => { modal.hidden = false; };
  const close = () => { modal.hidden = true; };
  document.getElementById('scienceButton')?.addEventListener('click', open);
  modal.querySelector('.modal-close')?.addEventListener('click', close);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
}
