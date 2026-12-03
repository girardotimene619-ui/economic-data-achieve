import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

const button = cva('button', {
  variants: { variant: { default: 'button-primary', outline: 'button-outline', ghost: 'button-ghost', active: 'button-active' } },
  defaultVariants: { variant: 'outline' },
})

export function Button({ variant, className, asChild, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'outline' | 'ghost' | 'active'
  asChild?: boolean
}) {
  const Component = asChild ? Slot : 'button'
  return <Component className={button({ variant, className })} {...props} />
}

export function PanelTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <h3 className="panel-title">{icon}{children}</h3>
}
