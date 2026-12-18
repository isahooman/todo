let dialogIdCounter = 0;

const VALID_BUTTON_STYLES = new Set(['primary', 'secondary', 'success', 'danger']);

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  Object.assign(node, props);

  for (const child of [].concat(children)) if (child) node.appendChild(child);

  return node;
};

class DialogInstance {
  #dialog;
  #setBusy;
  #buttons;

  constructor(dialog, setBusy, buttons = new Map()) {
    this.#dialog = dialog;
    this.#setBusy = setBusy;
    this.#buttons = buttons;

    dialog.addEventListener('close', () => dialog.remove());
  }

  close() {
    this.#dialog.close();
  }

  values() {
    const result = {};
    this.#dialog.querySelectorAll('[data-field-id]').forEach(field => {
      result[field.dataset.fieldId] = this.#getValue(field);
    });
    return result;
  }

  setValue(fieldId, value) {
    const control = this.#dialog.querySelector(`[data-field-id="${fieldId}"]`);
    if (control) control.value = value;
  }

  setButtonHidden(buttonId, hidden) {
    const btn = this.#buttons.get(buttonId);
    if (btn) btn.hidden = hidden;
  }

  setBusy(busy) {
    this.#setBusy?.(busy);
  }

  setError(message) {
    const error = this.#dialog.querySelector('.db-error');
    error.textContent = message || '';
    error.hidden = !message;
  }

  #getValue(control) {
    if (control instanceof HTMLInputElement && control.type === 'checkbox') return control.checked;
    if (control instanceof HTMLInputElement && control.type === 'file') return control.files;
    return control.value;
  }
}

export class DialogBuilder {
  #titleText = '';
  #descriptionText = '';
  #listItems = [];
  #fields = [];
  #buttons = [];
  #width = null;

  #fieldRenderers = {
    input: f => this.#renderTextControl('input', f),
    textarea: f => this.#renderTextControl('textarea', f),
    select: f => this.#renderSelect(f),
    file: f => this.#renderFile(f),
    checkbox: f => this.#renderCheckbox(f),
  };

  title(text) {
    this.#titleText = text;
    return this;
  }

  description(text) {
    this.#descriptionText = text;
    return this;
  }

  list(items) {
    this.#listItems = items.filter(Boolean);
    return this;
  }

  input(opts = {}) {
    this.#fields.push({ type: 'input', ...opts });
    return this;
  }

  select(opts = {}) {
    this.#fields.push({ type: 'select', ...opts });
    return this;
  }

  checkbox(opts = {}) {
    this.#fields.push({ type: 'checkbox', ...opts });
    return this;
  }

  file(opts = {}) {
    this.#fields.push({ type: 'file', ...opts });
    return this;
  }

  textarea(opts = {}) {
    this.#fields.push({ type: 'textarea', ...opts });
    return this;
  }

  width(px) {
    this.#width = px;
    return this;
  }

  button(text, { id, style, close = false, hidden = false, submit = false, onClick } = {}) {
    if (text === null) {
      this.#buttons.push({ spacer: true });
      return this;
    }
    style ??= close ? 'primary' : 'secondary';
    if (!VALID_BUTTON_STYLES.has(style)) throw new Error(`Invalid button style "${style}"`);

    this.#buttons.push({ id, text, style, close, hidden, submit, onClick });
    return this;
  }

  show() {
    this.#validateFields();

    const dialog = el('dialog', { className: 'db-dialog' });
    if (this.#width) dialog.style.setProperty('--db-dialog-width', `${this.#width}px`);
    const form = el('form', { className: 'db-form' });

    const id = ++dialogIdCounter;

    const titleId = this.#titleText ? `db-title-${id}` : null;
    const descId = this.#descriptionText ? `db-desc-${id}` : null;

    if (this.#titleText) {
      const header = el('header', { className: 'db-header' }, [
        el('h2', { id: titleId, className: 'db-title', textContent: this.#titleText }),
      ]);
      dialog.setAttribute('aria-labelledby', titleId);
      form.appendChild(header);
    } else {
      dialog.setAttribute('aria-label', 'Dialog');
    }

    if (this.#descriptionText) dialog.setAttribute('aria-describedby', descId);

    this.#appendBody(form, descId);

    const footer = el('footer', { className: 'db-footer' });

    const buttons = [];
    let busy = false;
    let primaryCfg = null;
    const btnCfgMap = new Map();

    const setBusy = state => {
      busy = state;
      buttons.forEach(b => {
        b.disabled = state;
      });
    };

    const namedButtons = new Map();
    const instance = new DialogInstance(dialog, setBusy, namedButtons);

    for (const cfg of this.#buttons) {
      if (cfg.spacer) {
        footer.appendChild(el('div'));
        continue;
      }

      const isPrimarySubmit = cfg.submit && !!cfg.onClick;

      const btn = el('button', {
        type: isPrimarySubmit ? 'submit' : 'button',
        className: `btn btn-${cfg.style}`,
        textContent: cfg.text,
      });

      if (isPrimarySubmit) {
        primaryCfg = cfg;
      } else {
        btn.commandForElement = dialog;

        if (cfg.onClick) {
          btn.command = '--invoke';
          btnCfgMap.set(btn, cfg);
        } else if (cfg.close) {
          btn.command = 'close';
        }
      }

      btn.hidden = cfg.hidden;
      if (cfg.id) namedButtons.set(cfg.id, btn);

      buttons.push(btn);
      footer.appendChild(btn);
    }

    const runAction = async cfg => {
      if (!cfg || busy) return;

      setBusy(true);
      try {
        await cfg.onClick(instance);
      } finally {
        setBusy(false);
      }

      if (cfg.close && dialog.open) instance.close();
    };

    dialog.addEventListener('command', e => {
      if (e.command !== '--invoke') return;
      runAction(btnCfgMap.get(e.source));
    });

    form.addEventListener('submit', e => {
      e.preventDefault();
      runAction(primaryCfg);
    });

    form.appendChild(footer);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    this.#focusFirst(form);

    dialog.showModal();
    return instance;
  }

  #validateFields() {
    const ids = new Set();

    for (const f of this.#fields) {
      if (!f.id) throw new Error('Field requires id');
      if (!f.label) throw new Error(`Field "${f.id}" requires label`);
      if (ids.has(f.id)) throw new Error(`Duplicate field id "${f.id}"`);
      ids.add(f.id);
    }
  }

  #appendBody(form, descId) {
    const section = el('section', { className: 'db-body' });

    if (this.#descriptionText)
      section.appendChild(el('p', { id: descId, className: 'db-description', textContent: this.#descriptionText }));

    if (this.#listItems.length)
      section.appendChild(
        el(
          'ul',
          { className: 'db-list' },
          this.#listItems.map(text => el('li', { textContent: text }))
        )
      );

    for (const field of this.#fields) {
      const renderer = this.#fieldRenderers[field.type];
      if (!renderer) throw new Error(`Unknown field type "${field.type}"`);

      const { wrapper } = renderer(field);
      section.appendChild(wrapper);
    }

    section.appendChild(el('p', { className: 'db-error', role: 'alert', hidden: true }));
    form.appendChild(section);
  }

  #renderTextControl(tag, field) {
    const control = el(tag, {
      id: field.id,
      name: field.id,
      className: 'db-control',
      value: field.value || '',
      placeholder: field.placeholder || '',
      readOnly: !!field.readOnly,
    });

    if (field.maxLength) control.maxLength = field.maxLength;

    const wrapper = el('div', { className: 'db-field' }, [
      el('label', { htmlFor: field.id, textContent: field.label, className: 'db-label' }),
      control,
      field.maxLength && this.#createCounter(control, field.maxLength),
    ]);

    control.dataset.fieldId = field.id;

    return { wrapper, control };
  }

  #renderSelect(field) {
    const control = el('select', {
      id: field.id,
      name: field.id,
      className: 'db-control',
    });

    for (const opt of field.options)
      control.appendChild(
        el('option', {
          value: opt.value,
          textContent: opt.text,
          selected: opt.value === field.value,
        })
      );

    const wrapper = el('div', { className: 'db-field' }, [
      el('label', { htmlFor: field.id, textContent: field.label, className: 'db-label' }),
      control,
    ]);

    control.dataset.fieldId = field.id;

    return { wrapper, control };
  }

  #renderCheckbox(field) {
    const control = el('input', {
      type: 'checkbox',
      id: field.id,
      name: field.id,
      checked: !!field.value,
    });

    const wrapper = el('div', { className: 'db-field db-field-checkbox' }, [
      control,
      el('label', { htmlFor: field.id, textContent: field.label, className: 'db-label' }),
    ]);

    control.dataset.fieldId = field.id;
    if (field.onChange) control.addEventListener('change', () => field.onChange(control.checked));

    return { wrapper, control };
  }

  #renderFile(field) {
    const control = el('input', {
      type: 'file',
      id: field.id,
      name: field.id,
      className: 'db-control',
      accept: field.accept || '',
    });

    const wrapper = el('div', { className: 'db-field' }, [
      el('label', { htmlFor: field.id, textContent: field.label, className: 'db-label' }),
      control,
    ]);

    control.dataset.fieldId = field.id;

    return { wrapper, control };
  }

  #createCounter(control, max) {
    const counter = el('div', { className: 'db-counter' });

    const update = () => {
      counter.textContent = `${control.value.length}/${max}`;
    };

    control.addEventListener('input', update);
    update();

    return counter;
  }

  #focusFirst(form) {
    const first = form.querySelector('.db-control:not([disabled])');
    first?.focus();
  }
}
