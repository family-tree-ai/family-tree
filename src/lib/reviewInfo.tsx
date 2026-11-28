import { createContext, useContext } from 'react';
import type { DecisionRecord } from '../types';

/**
 * Who decided each finding and when, and how to name a user, for every finding card
 * (the research list, the suggestions tree and the person's suggestions tab).
 */
export interface ReviewInfo {
  records: Record<string, DecisionRecord>;
  /** a user's name from their id ("local" = the browser-only prototype) */
  nameOf: (userId: string | undefined) => string | undefined;
  /** admins: attach a copy of the source they saved themselves (when it could not be saved automatically) */
  onAttachCopy?: (f: import('../types').Finding, file: File) => Promise<void>;
  /** admins: confirm by hand that the source names the person and says what is proposed */
  onVerify?: (f: import('../types').Finding) => void;
}

export const ReviewInfoContext = createContext<ReviewInfo>({ records: {}, nameOf: () => undefined });
export const useReviewInfo = () => useContext(ReviewInfoContext);
