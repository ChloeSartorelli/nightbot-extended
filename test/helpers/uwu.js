// Test helper: a valid UwU settings form, as the strings that a browser sends.
export const validUwuForm = (overrides = {}) => ({
    faceChance: '10',
    actionChance: '20',
    uwuChance: '30',
    minPunctuation: '2',
    maxPunctuation: '3',
    faces: ':3\n>:3',
    actions: 'waves',
    replacements: 'hello=hewwo\nbye = bai',
    keepWords: 'Lol\nrofl',
    ...overrides,
});
