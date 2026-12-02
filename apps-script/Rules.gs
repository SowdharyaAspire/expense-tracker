/**
 * Starting categories and merchant rules. setup() copies them into the Categories and Rules
 * sheets once; after that, edit the sheets (or the app) and these lists are not used again.
 */

// [name, kind, monthly budget (0 = none), emoji]
// kind: Expense (counts as spending), Saving (MF, RD...), Income, Transfer (between own accounts)
var DEFAULT_CATEGORIES = [
  ['Groceries', 'Expense', 0, '🛒'],
  ['Online Food', 'Expense', 0, '🍔'],
  ['Eating Out', 'Expense', 0, '🍽️'],
  ['Rent', 'Expense', 0, '🏠'],
  ['Medicine', 'Expense', 0, '💊'],
  ['Travel', 'Expense', 0, '🚕'],
  ['Fuel', 'Expense', 0, '⛽'],
  ['Bills & Recharge', 'Expense', 0, '💡'],
  ['Shopping', 'Expense', 0, '🛍️'],
  ['For Others', 'Expense', 0, '🤝'],
  ['Household', 'Expense', 0, '🧺'],
  ['Personal Care', 'Expense', 0, '💇'],
  ['Entertainment', 'Expense', 0, '🎬'],
  ['Education', 'Expense', 0, '📚'],
  ['Gifts & Functions', 'Expense', 0, '🎁'],
  ['Health Insurance', 'Expense', 0, '🩺'],
  ['Donations', 'Expense', 0, '🙏'],
  ['Cash Withdrawal', 'Expense', 0, '🏧'],
  ['Bank Charges', 'Expense', 0, '🧾'],
  ['Other', 'Expense', 0, '📦'],
  ['Uncategorised', 'Expense', 0, '❓'],
  ['Mutual Fund', 'Saving', 0, '📈'],
  ['RD', 'Saving', 0, '🏦'],
  ['Insurance', 'Saving', 0, '🛡️'],
  ['Fixed Deposit', 'Saving', 0, '🔒'],
  ['PPF', 'Saving', 0, '🏛️'],
  ['NPS', 'Saving', 0, '👵'],
  ['FD Withdrawal', 'Transfer', 0, '🔓'],
  ['Own Transfer', 'Transfer', 0, '🔁'],
  ['Loan', 'Transfer', 0, '🏦'],
  ['MF Redemption', 'Transfer', 0, '📤'],
  ['Salary', 'Income', 0, '💼'],
  ['Received', 'Income', 0, '📥'],
  ['Received Back', 'Income', 0, '↩️'],
  ['Refund', 'Income', 0, '💸'],
  ['Interest', 'Income', 0, '🪙'],
  ['Dividend', 'Income', 0, '💰']
];

// Default tax section per category (old tax regime names; new Income-tax Act 2025 numbers in TAX_SECTIONS in the app).
// A payment can override it (e.g. only ELSS mutual funds count for 80C, so Mutual Fund has no default).
var DEFAULT_TAX = {
  'Insurance': '80C', 'PPF': '80C', 'NPS': '80CCD(1B)', 'Health Insurance': '80D', 'Donations': '80G', 'Rent': 'HRA'
};

// [keyword, category, type] - first match wins, so specific names come before general ones.
// type defaults to Debit. Keywords match whole words, case-insensitive.
var DEFAULT_RULES = [
  ['instamart', 'Groceries'], ['swiggy genie', 'Other'],
  ['swiggy', 'Online Food'], ['zomato', 'Online Food'], ['eatsure', 'Online Food'], ['dominos', 'Online Food'],
  ['bigbasket', 'Groceries'], ['blinkit', 'Groceries'], ['zepto', 'Groceries'], ['grofers', 'Groceries'],
  ['dmart', 'Groceries'], ['avenue supermarts', 'Groceries'], ['jiomart', 'Groceries'], ['reliance fresh', 'Groceries'],
  ['reliance smart', 'Groceries'], ['more retail', 'Groceries'], ['nilgiris', 'Groceries'], ['supermarket', 'Groceries'],
  ['pharmeasy', 'Medicine'], ['1mg', 'Medicine'], ['tata 1mg', 'Medicine'], ['netmeds', 'Medicine'],
  ['apollo', 'Medicine'], ['medplus', 'Medicine'], ['pharmacy', 'Medicine'], ['medicals', 'Medicine'],
  ['medical', 'Medicine'], ['hospital', 'Medicine'], ['clinic', 'Medicine'], ['diagnostics', 'Medicine'],
  ['uber', 'Travel'], ['ola', 'Travel'], ['olacabs', 'Travel'], ['rapido', 'Travel'], ['namma yatri', 'Travel'],
  ['irctc', 'Travel'], ['redbus', 'Travel'], ['makemytrip', 'Travel'], ['goibibo', 'Travel'], ['ixigo', 'Travel'],
  ['indigo', 'Travel'], ['metro', 'Travel'], ['cmrl', 'Travel'], ['fastag', 'Travel'],
  ['indian oil', 'Fuel'], ['iocl', 'Fuel'], ['bharat petroleum', 'Fuel'], ['bpcl', 'Fuel'], ['hpcl', 'Fuel'],
  ['petrol', 'Fuel'], ['fuel', 'Fuel'],
  ['airtel', 'Bills & Recharge'], ['jio', 'Bills & Recharge'], ['vodafone', 'Bills & Recharge'],
  ['tangedco', 'Bills & Recharge'], ['tneb', 'Bills & Recharge'], ['bescom', 'Bills & Recharge'],
  ['electricity', 'Bills & Recharge'], ['act fibernet', 'Bills & Recharge'], ['recharge', 'Bills & Recharge'],
  ['bill payment', 'Bills & Recharge'], ['bbps', 'Bills & Recharge'], ['gas', 'Bills & Recharge'],
  ['netflix', 'Entertainment'], ['apple me', 'Entertainment'], ['apple media', 'Entertainment'], ['hotstar', 'Entertainment'], ['spotify', 'Entertainment'],
  ['bookmyshow', 'Entertainment'], ['youtube', 'Entertainment'], ['prime video', 'Entertainment'],
  ['amazon', 'Shopping'], ['flipkart', 'Shopping'], ['myntra', 'Shopping'], ['meesho', 'Shopping'],
  ['ajio', 'Shopping'], ['nykaa', 'Personal Care'], ['salon', 'Personal Care'],
  ['star health', 'Health Insurance'], ['care health', 'Health Insurance'], ['niva bupa', 'Health Insurance'],
  ['health insurance', 'Health Insurance'], ['mediclaim', 'Health Insurance'], ['hdfc ergo', 'Health Insurance'],
  ['nps', 'NPS'], ['nps trust', 'NPS'], ['protean', 'NPS'], ['nsdl e-gov', 'NPS'], ['ppf', 'PPF'], ['public provident', 'PPF'],
  ['donation', 'Donations'], ['pm cares', 'Donations'],
  ['loan against fd', 'Loan'], ['loan against fd', 'Loan', 'Credit'], ['lad', 'Loan'], ['lad', 'Loan', 'Credit'],
  ['rd instalment', 'RD'], ['debit card annual fee', 'Bank Charges'], ['amc', 'Bank Charges'], ['bmtc', 'Travel'],
  ['fixed deposit', 'Fixed Deposit'], ['term deposit', 'Fixed Deposit'], ['fd', 'Fixed Deposit'], ['td', 'Fixed Deposit'],
  ['fd interest', 'Interest', 'Credit'], ['int trf', 'Interest', 'Credit'], ['fd int', 'Interest', 'Credit'],
  ['cash deposit', 'Own Transfer', 'Credit'], ['lad', 'Loan'], ['lad', 'Loan', 'Credit'], ['loan against fd', 'Loan'],
  ['loan against fd', 'Loan', 'Credit'], ['loan repayment', 'Loan'], ['loan settlement', 'Loan'],
  ['cemtex', 'Dividend', 'Credit'], ['div', 'Dividend', 'Credit'], ['dividend', 'Dividend', 'Credit'],
  ['indian clearing', 'MF Redemption', 'Credit'], ['indian clearin', 'MF Redemption', 'Credit'],
  ['bank charges', 'Bank Charges'], ['charges', 'Bank Charges'], ['charge', 'Bank Charges'],
  ['bundl', 'Online Food'], ['bundl techn', 'Online Food'], ['kotakmutua', 'Mutual Fund'], ['kotak mutual', 'Mutual Fund'],
  ['postal.ins', 'Insurance'], ['post al.ins', 'Insurance'], ['fd interest', 'Interest', 'Credit'], ['int pd', 'Interest', 'Credit'],
  ['fd closure', 'FD Withdrawal', 'Credit'], ['fd maturity', 'FD Withdrawal', 'Credit'], ['premature', 'FD Withdrawal', 'Credit'],
  ['fixed deposit', 'FD Withdrawal', 'Credit'], ['term deposit', 'FD Withdrawal', 'Credit'], ['fd', 'FD Withdrawal', 'Credit'],
  ['iciciprude', 'Mutual Fund'], ['icici prudential', 'Mutual Fund'], ['icici pru', 'Mutual Fund'],
  ['bajaj l', 'Insurance'], ['bajaj allianz', 'Insurance'], ['bajaj life', 'Insurance'], ['postal life', 'Insurance'],
  ['postal life insurance', 'Insurance'], ['pli', 'Insurance'], ['lic', 'Insurance'], ['insurance', 'Insurance'],
  ['mutual fund', 'Mutual Fund'], ['iccl', 'Mutual Fund'], ['indian clearing', 'Mutual Fund'], ['indian clearin', 'Mutual Fund'], ['bse ltd', 'Mutual Fund'], ['nse clearing', 'Mutual Fund'],
  ['cams', 'Mutual Fund'], ['kfintech', 'Mutual Fund'], ['groww', 'Mutual Fund'], ['zerodha', 'Mutual Fund'],
  ['kuvera', 'Mutual Fund'], ['coin by zerodha', 'Mutual Fund'], ['sip', 'Mutual Fund'],
  ['rd installment', 'RD'], ['rd instalment', 'RD'], ['recurring deposit', 'RD'], ['rd', 'RD'],
  ['rent', 'Rent'], ['atm', 'Cash Withdrawal'], ['cash withdrawal', 'Cash Withdrawal'],
  ['salary', 'Salary', 'Credit'], ['sal', 'Salary', 'Credit'], ['refund', 'Refund', 'Credit'],
  ['reversal', 'Refund', 'Credit'], ['olr adj', 'Interest', 'Credit'], ['reversed', 'Refund', 'Credit'], ['int.pd', 'Interest', 'Credit'],
  ['interest', 'Interest', 'Credit']
];
