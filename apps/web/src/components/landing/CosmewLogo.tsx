import {useId} from 'react';
import {cn} from '@/lib/utils';

interface CosmewLogoProps {
  className?: string;
}

export function CosmewLogo({className}: CosmewLogoProps) {
  const maskId = `cosmew-cutout-${useId().replace(/:/g, '')}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <defs>
        <mask id={maskId}>
          <rect width="32" height="32" fill="#ffffff" />
          <path
            d="M10.4 16L13.9 18.8L10.4 21.6"
            stroke="#000000"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M17 21.6H21.6" stroke="#000000" strokeWidth="2.4" strokeLinecap="round" />
        </mask>
      </defs>
      <path
        mask={`url(#${maskId})`}
        fill="currentColor"
        d="M16 9.5H18.8Q19.6 9.5 20.2 8.9L24.5 4.6C25.8 3.3 27 3.9 27 5.7V18.2C27 24.1 22.4 28 16 28C9.6 28 5 24.1 5 18.2V5.7C5 3.9 6.2 3.3 7.5 4.6L11.8 8.9Q12.4 9.5 13.2 9.5Z"
      />
    </svg>
  );
}
