export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'small' | 'medium' | 'large';
export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export function classNames(...values: readonly (string | false | null | undefined)[]): string {
  return values.filter(Boolean).join(' ');
}
export function buttonClass(variant: ButtonVariant = 'primary', size: ButtonSize = 'medium'): string {
  return `axr-button axr-button--${variant} axr-button--${size}`;
}
export function inputClass(hasError = false): string {
  return classNames('axr-input', hasError && 'axr-input--error');
}
export function badgeClass(tone: BadgeTone = 'neutral'): string { return `axr-badge axr-badge--${tone}`; }

export interface ButtonOptions {
  readonly label: string;
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly onClick?: (event: MouseEvent) => void;
}
export function createButtonElement(documentRef: Document, options: ButtonOptions): HTMLButtonElement {
  const element = documentRef.createElement('button');
  element.type = options.type ?? 'button';
  element.className = buttonClass(options.variant, options.size);
  element.textContent = options.label;
  element.disabled = options.disabled ?? false;
  if (options.ariaLabel) element.setAttribute('aria-label', options.ariaLabel);
  if (options.onClick) element.addEventListener('click', options.onClick);
  return element;
}

export interface InputOptions {
  readonly label: string;
  readonly name: string;
  readonly type?: 'text' | 'email' | 'password' | 'search' | 'number';
  readonly placeholder?: string;
  readonly value?: string;
  readonly required?: boolean;
  readonly error?: string;
  readonly id?: string;
}
export function createInputField(documentRef: Document, options: InputOptions): HTMLDivElement {
  const wrapper = documentRef.createElement('div');
  wrapper.className = 'axr-field';
  const id = options.id ?? `axr-${options.name.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const label = documentRef.createElement('label');
  label.className = 'axr-label';
  label.htmlFor = id;
  label.textContent = options.label;
  const input = documentRef.createElement('input');
  input.id = id;
  input.name = options.name;
  input.type = options.type ?? 'text';
  input.className = inputClass(Boolean(options.error));
  input.placeholder = options.placeholder ?? '';
  input.value = options.value ?? '';
  input.required = options.required ?? false;
  if (options.error) {
    input.setAttribute('aria-invalid', 'true');
    const error = documentRef.createElement('p');
    error.className = 'axr-field__error';
    error.textContent = options.error;
    error.id = `${id}-error`;
    input.setAttribute('aria-describedby', error.id);
    wrapper.append(label, input, error);
  } else wrapper.append(label, input);
  return wrapper;
}

export function createBadgeElement(documentRef: Document, label: string, tone: BadgeTone = 'neutral'): HTMLSpanElement {
  const element = documentRef.createElement('span');
  element.className = badgeClass(tone);
  element.textContent = label;
  return element;
}

export function createAlertElement(documentRef: Document, title: string, message: string, tone: 'info' | 'success' | 'warning' | 'danger' = 'info'): HTMLDivElement {
  const element = documentRef.createElement('div');
  element.className = `axr-alert axr-alert--${tone}`;
  element.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
  const heading = documentRef.createElement('strong');
  heading.textContent = title;
  const body = documentRef.createElement('span');
  body.textContent = message;
  element.append(heading, body);
  return element;
}

export interface ModalController { readonly element: HTMLDialogElement; open(): void; close(): void; destroy(): void; }
export function createModal(documentRef: Document, title: string, content: Node): ModalController {
  const dialog = documentRef.createElement('dialog');
  dialog.className = 'axr-modal';
  dialog.setAttribute('aria-labelledby', 'axr-modal-title');
  const header = documentRef.createElement('header');
  header.className = 'axr-modal__header';
  const heading = documentRef.createElement('h2');
  heading.id = 'axr-modal-title';
  heading.textContent = title;
  const closeButton = createButtonElement(documentRef, { label: 'Close', variant: 'ghost', ariaLabel: 'Close dialog', onClick: () => dialog.close() });
  header.append(heading, closeButton);
  const body = documentRef.createElement('div');
  body.className = 'axr-modal__body';
  body.append(content);
  dialog.append(header, body);
  documentRef.body.append(dialog);
  return {
    element: dialog,
    open: () => { if (!dialog.open) dialog.showModal(); },
    close: () => { if (dialog.open) dialog.close(); },
    destroy: () => { if (dialog.open) dialog.close(); dialog.remove(); },
  };
}

export interface ToastOptions { readonly message: string; readonly tone?: BadgeTone; readonly durationMs?: number; }
export function showToast(documentRef: Document, options: ToastOptions): HTMLElement {
  let region = documentRef.querySelector<HTMLElement>('[data-axr-toast-region]');
  if (!region) {
    region = documentRef.createElement('div');
    region.dataset['axrToastRegion'] = 'true';
    region.className = 'axr-toast-region';
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-relevant', 'additions');
    documentRef.body.append(region);
  }
  const toast = documentRef.createElement('div');
  toast.className = `axr-toast axr-toast--${options.tone ?? 'neutral'}`;
  toast.setAttribute('role', options.tone === 'danger' ? 'alert' : 'status');
  toast.textContent = options.message;
  region.append(toast);
  const duration = Math.max(500, options.durationMs ?? 3500);
  const timer = globalThis.setTimeout(() => toast.remove(), duration);
  toast.addEventListener('click', () => { globalThis.clearTimeout(timer); toast.remove(); });
  return toast;
}
