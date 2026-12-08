// WB Express groups - one per QA test-design workbook in S:\Shared Folders\Policy Center Initiative\Quality Assurance\Amit\WB Express.
// naics: code used for the in-group submission; otherNaics: a code outside every WBX group (standard BOP cases).
// groupQuestions: account-level underwriting questions the workbook says this NAICS group adds (text snippets).
// fatal: [snippet, answer] pairs the workbook lists as fatal (decline) responses for this group.
const path = require('path');
const WBX_DIR = process.env.WBX_DESIGN_DIR || 'S:\\Shared Folders\\Policy Center Initiative\\Quality Assurance\\Amit\\WB Express';

const GROUPS = {
  AUTO_SERVICES: {
    story: 'ABP-1814', label: 'Other Auto Services', naics: '811121', naicsPattern: '8111**', businessType: 'Auto Services', classPrefer: 'Body Shops',
    workbook: path.join(WBX_DIR, 'ABP-1814_WBExpress - Other Auto Services - Test Design.xlsx'),
    groupQuestions: [], answers: [],
  },
  OFFICE_CONDO: {
    story: 'ABP-1817', label: 'Other Office Condominium', naics: '813990', naicsPattern: '813990', businessType: 'Office',
    workbook: path.join(WBX_DIR, 'ABP-1817_WBExpress - Other Office Condominium - Test Design.xlsx'),
    groupQuestions: [], answers: [],
  },
  SELF_STORAGE: {
    story: 'ABP-1820', label: 'Other Self-Storage Facility', naics: '531130', naicsPattern: '531130', businessType: 'Self-Storage', classPrefer: 'Self-',
    workbook: path.join(WBX_DIR, 'ABP-1820_WBExpress - Other Self-Storage Facility_Test Design.xlsx'),
    conditionalQuestions: { 'fenced-in with secured and gated access': 'outside yard storage = Yes' },
    groupQuestions: ['outside yard storage', 'fenced-in with secured and gated access', 'rent or loan their owned trucks', 'portable storage units', 'no storage of flammable or hazardous'],
    answers: [['outside yard storage', 'No'], ['rent or loan their owned trucks', 'No'], ['portable storage units', 'No'], ['no storage of flammable or hazardous', 'Yes']],
  },
  WHOLESALER: {
    story: 'ABP-1823', label: 'Wholesaler', naics: '423210', naicsPattern: '42****', businessType: 'Wholesaler',
    workbook: path.join(WBX_DIR, 'ABP-1823-WBExpress-Wholesaler-Test_Plan.xlsx'),
    groupQuestions: ['refrigerant recycling', 'butchering or slaughtering'],
    answers: [['refrigerant recycling', 'No'], ['butchering or slaughtering', 'No'], ['burglar alarm', 'Yes']],
  },
  RESTAURANTS: {
    story: 'ABP-1824', label: 'Other Restaurants (ALL)', naics: '722511', naicsPattern: '722***', businessType: 'Restaurant',
    workbook: path.join(WBX_DIR, 'ABP-1824-WBExpress - Other Restaurants (ALL)_Test Design.xlsx'),
    groupQuestions: ['apartment tenants', 'restaurant business type'],
    restaurantTypes: ['Restaurant-Casual Dining', 'Restaurant-Fast Food', 'Restaurant-Fine Dining', 'Restaurant-Limited Cooking'],
    answers: [['apartment tenants', 'No'], ['restaurant business type', 'Restaurant-Casual Dining'], ['commercial cooking', 'No'], ['open and operating year-round', 'Yes']],
  },
};
if (process.env.WBX_NAICS) for (const k of Object.keys(GROUPS)) GROUPS[k].naics = process.env.WBX_NAICS;
if (process.env.WBX_BUILDING) for (const k of Object.keys(GROUPS)) GROUPS[k].answers = [['Will building coverage be requested', process.env.WBX_BUILDING], ...GROUPS[k].answers];
const OTHER_NAICS = '811210'; // the standard-BOP contractor code the existing BOP flow already uses

module.exports = { GROUPS, OTHER_NAICS, WBX_DIR };
