import type {Metadata} from 'next';
import IllustEditor from '@/components/illust/illust-editor';
import '@/assets/css/illust.css';

export const metadata: Metadata = {
  title: 'Illust',
  description: 'Local vector editor',
  robots: {
    index: false,
    follow: false
  }
};

export default function IllustPage() {
  return <IllustEditor />;
}
