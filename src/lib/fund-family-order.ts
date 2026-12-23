import type { FundShare } from '../data/types';

/**
 * 两指数共用的基金公司顺序（按公司名拼音）。
 * 与 miniprogram/utils/store.js 的 COMPANY_ORDER 逐字一致；门禁会阻止两边漂移。
 * 不用 localeCompare：不同构建机/手机 ICU 可能给出不同中文排序。
 */
export const FAMILY_COMPANY_ORDER = [
  '宝盈', '博时', '大成', '广发', '国泰', '华安', '华泰柏瑞', '华夏', '汇添富',
  '嘉实', '建信', '摩根', '南方', '天弘', '万家', '易方达', '招商',
];

interface FamilyGroup {
  currency: string;
  shares: FundShare[];
}

/** 已登记公司按拼音表；未登记公司稳定排后，再按公司/基金名/币种确定顺序。 */
export function compareFamilyGroups(a: FamilyGroup, b: FamilyGroup): number {
  const ac = a.shares[0].company;
  const bc = b.shares[0].company;
  const ai0 = FAMILY_COMPANY_ORDER.indexOf(ac);
  const bi0 = FAMILY_COMPANY_ORDER.indexOf(bc);
  const ai = ai0 < 0 ? FAMILY_COMPANY_ORDER.length : ai0;
  const bi = bi0 < 0 ? FAMILY_COMPANY_ORDER.length : bi0;
  if (ai !== bi) return ai - bi;
  if (ac !== bc) return ac < bc ? -1 : 1;
  const an = a.shares[0].baseName;
  const bn = b.shares[0].baseName;
  if (an !== bn) return an < bn ? -1 : 1;
  return a.currency === b.currency ? 0 : a.currency === 'USD' ? 1 : -1;
}
