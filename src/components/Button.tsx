import type { ButtonHTMLAttributes } from 'react'

const BUTTON_CLASS = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50'

const VARIANTS = { primary: 'btn-primary', secondary: 'btn-secondary', 'danger-soft': 'btn-danger-soft' }

export default function Button({ variant = 'secondary', className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger-soft' }) {
  return <button {...props} type={type} className={`${BUTTON_CLASS} ${VARIANTS[variant]} ${className}`} />
}
