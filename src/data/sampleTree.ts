import type { FamilyData, Finding } from '../types';

/**
 * Purely fictional 3-generation interactive sample family tree for visitors
 * exploring the app from the Public Landing Page ("See a sample tree", Issue #29).
 */
export const SAMPLE_TREE_DATA: FamilyData = {
  people: {
    'sample-gf1': {
      id: 'sample-gf1',
      firstName: 'Mateo',
      lastName: 'Rivera',
      sex: 'M',
      deceased: true,
      birth: { date: '1898-04-12', place: 'Lisbon, Portugal' },
      death: { date: '1974-11-03', place: 'Buenos Aires, Argentina' },
      bio: 'Fictional sample ancestor — marine cartographer who emigrated from Lisbon to Buenos Aires in 1923.',
    },
    'sample-gm1': {
      id: 'sample-gm1',
      firstName: 'Elena',
      lastName: 'Morales',
      marriedName: 'Rivera',
      sex: 'F',
      deceased: true,
      birth: { date: '1903-09-20', place: 'Seville, Spain' },
      death: { date: '1988-02-17', place: 'Buenos Aires, Argentina' },
      bio: 'Fictional sample ancestor — music teacher and amateur botanist.',
    },
    'sample-gf2': {
      id: 'sample-gf2',
      firstName: 'Henrik',
      lastName: 'Lindqvist',
      sex: 'M',
      deceased: true,
      birth: { date: '1905-06-08', place: 'Gothenburg, Sweden' },
      death: { date: '1981-07-19', place: 'Chicago, USA' },
    },
    'sample-gm2': {
      id: 'sample-gm2',
      firstName: 'Clara',
      lastName: 'Berg',
      marriedName: 'Lindqvist',
      sex: 'F',
      deceased: true,
      birth: { date: '1908-01-25', place: 'Uppsala, Sweden' },
      death: { date: '1992-12-04', place: 'Chicago, USA' },
    },
    'sample-f': {
      id: 'sample-f',
      firstName: 'Carlos',
      lastName: 'Rivera',
      sex: 'M',
      deceased: true,
      birth: { date: '1932-05-14', place: 'Buenos Aires, Argentina' },
      death: { date: '2016-08-22', place: 'Madrid, Spain' },
      bio: 'Fictional sample parent — architect who worked in Buenos Aires and Madrid.',
    },
    'sample-m': {
      id: 'sample-m',
      firstName: 'Astrid',
      lastName: 'Lindqvist',
      marriedName: 'Rivera',
      sex: 'F',
      deceased: false,
      birth: { date: '1938-10-02', place: 'Chicago, USA' },
    },
    'sample-me': {
      id: 'sample-me',
      firstName: 'Sofia',
      lastName: 'Rivera',
      sex: 'F',
      deceased: false,
      birth: { date: '1968-03-19', place: 'Madrid, Spain' },
    },
    'sample-bro': {
      id: 'sample-bro',
      firstName: 'Lucas',
      lastName: 'Rivera',
      sex: 'M',
      deceased: false,
      birth: { date: '1971-07-09', place: 'Madrid, Spain' },
    },
  },
  unions: {
    'sample-u1': {
      id: 'sample-u1',
      partners: ['sample-gf1', 'sample-gm1'],
      children: ['sample-f'],
      kind: 'married',
      marriage: { date: '1926-06-15', place: 'Buenos Aires, Argentina' },
    },
    'sample-u2': {
      id: 'sample-u2',
      partners: ['sample-gf2', 'sample-gm2'],
      children: ['sample-m'],
      kind: 'married',
      marriage: { date: '1934-09-01', place: 'Chicago, USA' },
    },
    'sample-u3': {
      id: 'sample-u3',
      partners: ['sample-f', 'sample-m'],
      children: ['sample-me', 'sample-bro'],
      kind: 'married',
      marriage: { date: '1965-04-10', place: 'Madrid, Spain' },
    },
  },
};

export const SAMPLE_HOME_ID = 'sample-me';

export const SAMPLE_FINDINGS: Finding[] = [
  {
    id: 'sample-finding-1',
    personId: 'sample-gf1',
    personName: 'Mateo Rivera',
    type: 'field',
    field: 'birth.place',
    value: 'Alfama, Lisbon, Portugal',
    current: 'Lisbon, Portugal',
    confidence: 'high',
    sourceTitle: 'Sample Port Arrival Ledger, 1923 (Fictional Archive)',
    sourceQuote: 'Mateo Rivera, age 25, cartographer, born Alfama, Lisbon, arrived Buenos Aires 14 May 1923.',
    foundBy: 'research',
    foundAt: '2026-12-01',
  },
];
