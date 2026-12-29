import type { OfficeStyleId } from '@/lib/office/styles';
import { aotearoa } from './aotearoa';
import { china } from './china';
import { christmas } from './christmas';
import { diwali } from './diwali';
import { eid } from './eid';
import { greece } from './greece';
import { halloween } from './halloween';
import { japan } from './japan';
import { lunar } from './lunar';
import { mexico } from './mexico';
import { midautumn } from './midautumn';
import { morocco } from './morocco';
import { studio } from './studio';
import type { OfficeStyle } from './types';

export const OFFICE_STYLES: Readonly<Record<OfficeStyleId, OfficeStyle>> = {
  studio, japan, china, aotearoa, morocco, greece, mexico, lunar, eid, diwali, midautumn, halloween, christmas,
};
