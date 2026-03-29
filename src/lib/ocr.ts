import Tesseract from 'tesseract.js';

export async function extractReceiptData(imageFile: File) {
  const { data: { text } } = await Tesseract.recognize(
    imageFile,
    'eng',
    { 
      logger: m => console.log(`[OCR Progress]`, m),
      // PSM 3 is Auto Page Segmentation - good for mixed layouts
    }
  );

  console.log("--- RAW OCR START ---");
  console.log(text);
  console.log("--- RAW OCR END ---");

  // 1. Text Normalization (Fix common OCR errors)
  const normalizedText = text
    .replace(/(\d{1,2})[|!\\/](\d{1,2})[|!\\/](\d{2,4})/g, '$1/$2/$3') // Fix separators
    .replace(/(\d{1,2})[|!\\/](\d{1,2})/g, '$1/$2'); // Fix short dates
  
  const rawLines = normalizedText.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  
  // 2. Final Amount Suite (Multi-Strategy)
  let finalAmount = '';
  const amountKeywords = /TOTAL|AMT|AMOUNT|SUM|DUE|PAYABLE|GRAND TOTAL|NET|BILL AMT|GST TOTAL/i;
  
  // Strategy A: Line-by-Line Keyword Match
  for (const line of rawLines) {
    if (amountKeywords.test(line)) {
      const match = line.match(/(\d+[.,]\d{2})/);
      if (match) {
        finalAmount = match[1].replace(',', '.');
        break;
      }
    }
  }

  // Strategy B: Largest Number Fallback with Phone Number Guard
  if (!finalAmount) {
    const allPrices = normalizedText.match(/\d+[.,]\d{2}/g);
    if (allPrices && allPrices.length > 0) {
      const numericPrices = allPrices
        .map(p => p.replace(',', '.'))
        .filter(p => !/^\d{10,}$/.test(p.replace('.', ''))) // Phone Number Guard
        .map(p => parseFloat(p));
      
      if (numericPrices.length > 0) {
        finalAmount = Math.max(...numericPrices).toString();
      }
    }
  }

  // 3. Robust Multi-Pass Date Extraction (Fuzzy Lookahead)
  let finalDate = new Date().toISOString().split('T')[0];
  const dateKeywords = /DATE|ISSUED|TRANSACTION|DT|BILL DATE|INV DATE/i;
  
  let dateTextToSearch = normalizedText;
  
  // Strategy A: Keyword Lookahead
  const keywordPos = normalizedText.search(dateKeywords);
  if (keywordPos !== -1) {
    // Look at the next 60 characters for a date pattern
    const lookahead = normalizedText.substring(keywordPos, keywordPos + 60);
    const match = lookahead.match(/(\d{1,4}[\/\-.\s]\d{1,2}[\/\-.\s]\d{2,4})/) ||
                  lookahead.match(/((?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[a-z]*[\s.]\d{1,2}[\s,.]\d{2,4})/i);
    if (match) {
      dateTextToSearch = match[0];
    }
  }

  // Strategy B: Standard Formats
  const standardDate = dateTextToSearch.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2})/) || // YYYY-MM-DD
                        dateTextToSearch.match(/(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/); // DD/MM/YYYY
  
  // Strategy C: Written Format
  const writtenDate = dateTextToSearch.match(/((?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[a-z]*[\s.]\d{1,2}[\s,.]\d{2,4})/i) ||
                      dateTextToSearch.match(/(\d{1,2}[\s.]?(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[a-z]*[\s,.]\d{2,4})/i);

  const bestMatch = (standardDate ? standardDate[1] : null) || 
                    (writtenDate ? writtenDate[1] : null);

  if (bestMatch) {
    try {
      const cleanedDateString = bestMatch.replace(/[|!\\/]/g, '/').trim();
      const d = new Date(cleanedDateString);
      if (!isNaN(d.getTime())) {
        const year = d.getFullYear();
        if (year > 2000 && year < 2035) {
          finalDate = d.toISOString().split('T')[0];
        }
      }
    } catch (e) {
      console.warn("Date parsing failed", e);
    }
  }
  
  // Categorization Logic
  const lowerText = normalizedText.toLowerCase();
  let category = 'Other';
  if (lowerText.match(/flight|airline|airways|uber|lyft|taxi|train/i)) category = 'Travel';
  if (lowerText.match(/coffee|starbucks|restaurant|cafe|bistro|grill|burger|pizza/i)) category = 'Meals';
  if (lowerText.match(/hotel|motel|inn|suites/i)) category = 'Accommodation';
  if (lowerText.match(/software|cloud|aws|google|microsoft|subscription/i)) category = 'Software';
  if (lowerText.match(/staples|office|paper|ink/i)) category = 'Office Supplies';

  // Try to find merchant (usually first non-trivial line)
  let merchant = rawLines.length > 0 ? rawLines[0] : 'Scanned Merchant';
  if (merchant.length < 3 && rawLines.length > 1) merchant = rawLines[1];

  return {
    rawText: normalizedText,
    amount: finalAmount,
    date: finalDate,
    merchant: merchant,
    category: category,
    description: `Receipt scan from ${merchant} via OCR.`
  };
}
