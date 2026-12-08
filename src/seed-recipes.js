// Sample recipes: which items each dish needs. Taken from the ingredient list the group provided.
// Optional ingredients (paprika, mayonnaise, egg, pineapple juice, tripe...) are left out on purpose:
// the chef can still add any item with "+ Add item". Quantities are NOT stored here, the chef types them.
// These are SAMPLE recipes; replace them with the client's own recipes when available.

// Items that are not in seed-items.json yet: [name, unit]
const NEW_ITEMS = [
  ['Ham slices', 'pack'], ['Mirin', 'L'], ['Sesame seeds', 'pack'], ['Hot sauce', 'bottle'],
  ['Garlic powder', 'pack'], ['Cayenne pepper', 'pack'], ['Fermented black beans (tausi)', 'jar'],
  ['Dried banana blossoms', 'pack'], ['Chicken liver', 'kg'], ['Liquid seasoning', 'bottle'],
  ['Green olives', 'jar'], ['Beef sirloin', 'kg'], ['Beef broth cubes', 'pack'], ['Chicken broth cubes', 'pack'],
  ['Worcestershire sauce', 'bottle'], ['Sesame oil', 'bottle'], ['Ground toasted rice', 'kg'],
  ['Annatto (atsuete) powder', 'pack'], ['Banana heart (puso ng saging)', 'pcs'], ['Quail eggs', 'pack'],
  ['Mixed vegetables', 'kg'], ['Baby corn', 'can'], ['Bitter melon (ampalaya)', 'kg'], ['Okra', 'kg'],
  ['Chinese sausage (chorizo de bilao)', 'pack'], ['Wood ear mushrooms', 'pack'], ['Condensed milk', 'can'],
  ['Fresh milk', 'L'],
];

// dish name -> item names (must match Items.ItemName)
const RECIPES = {
  'Chicken Cordon Bleu': ['Chicken breast fillet', 'Ham slices', 'Cheese', 'All-purpose flour', 'Eggs', 'Breadcrumbs', 'Salt', 'Black pepper', 'Cooking oil'],
  'Garlic Butter Fried Chicken': ['Whole dressed chicken', 'Butter', 'Garlic', 'All-purpose flour', 'Cornstarch', 'Salt', 'Black pepper', 'Cooking oil'],
  'Chicken Teriyaki': ['Chicken thigh', 'Soy sauce', 'Sugar', 'Mirin', 'Ginger', 'Garlic', 'Sesame seeds', 'Spring onion', 'Cooking oil'],
  'Spicy Buffalo Wings': ['Chicken wings', 'Hot sauce', 'Butter', 'Vinegar', 'Garlic powder', 'Cayenne pepper', 'Salt', 'Black pepper', 'Cooking oil'],

  'Pork Humba': ['Pork belly (liempo)', 'Soy sauce', 'Vinegar', 'Brown sugar', 'Fermented black beans (tausi)', 'Dried banana blossoms', 'Bay leaves', 'Garlic', 'White onion', 'Black pepper'],
  'Lechon Kawali': ['Pork belly (liempo)', 'Bay leaves', 'Black pepper', 'Garlic', 'Salt', 'Cooking oil'],
  'Pork Sisig': ['Pork belly (liempo)', 'Chicken liver', 'Red onion', 'Calamansi', 'Siling labuyo', 'Soy sauce', 'Liquid seasoning', 'Butter'],
  'Sweet and Sour Pork': ['Pork belly (liempo)', 'Red bell pepper', 'Green bell pepper', 'Carrots', 'White onion', 'Pineapple tidbits', 'Vinegar', 'Brown sugar', 'Banana ketchup', 'Soy sauce', 'Cornstarch', 'Eggs', 'All-purpose flour', 'Salt', 'Black pepper', 'Cooking oil'],

  'Beef Caldereta': ['Beef chuck', 'Tomato sauce', 'Liver spread', 'Potatoes', 'Carrots', 'Red bell pepper', 'Green bell pepper', 'Green olives', 'Cheese', 'Garlic', 'White onion', 'Bay leaves', 'Siling labuyo', 'Soy sauce', 'Cooking oil'],
  'Roast Beef with Mushroom Sauce': ['Beef sirloin', 'Button mushroom', 'Beef broth cubes', 'Butter', 'All-purpose flour', 'Garlic', 'White onion', 'Worcestershire sauce', 'Salt', 'Black pepper', 'Cooking oil'],
  'Beef with Broccoli': ['Beef sirloin', 'Broccoli', 'Oyster sauce', 'Soy sauce', 'Cornstarch', 'Brown sugar', 'Sesame oil', 'Ginger', 'Garlic', 'Beef broth cubes', 'Cooking oil'],
  'Beef Kare-Kare': ['Beef shank', 'Peanut butter', 'Ground toasted rice', 'Annatto (atsuete) powder', 'Green beans (sitao)', 'Eggplant', 'Pechay', 'Banana heart (puso ng saging)', 'Garlic', 'White onion', 'Bagoong (shrimp paste)'],

  'Chopsuey': ['Cabbage', 'Carrots', 'Cauliflower', 'Broccoli', 'Snow peas', 'Red bell pepper', 'Quail eggs', 'Shrimp', 'Oyster sauce', 'Cornstarch', 'Garlic', 'White onion', 'Chicken broth cubes', 'Cooking oil'],
  'Buttered Mixed Vegetables': ['Mixed vegetables', 'Butter', 'Garlic', 'Salt', 'Black pepper'],
  'Four Seasons Vegetables': ['Broccoli', 'Cauliflower', 'Carrots', 'Baby corn', 'Oyster sauce', 'Garlic', 'Cornstarch', 'Sesame oil', 'Salt', 'Black pepper', 'Cooking oil'],
  'Pinakbet': ['Squash (kalabasa)', 'Green beans (sitao)', 'Eggplant', 'Bitter melon (ampalaya)', 'Okra', 'Pork belly (liempo)', 'Bagoong (shrimp paste)', 'Tomatoes', 'Garlic', 'White onion', 'Ginger', 'Cooking oil'],

  'Pancit Canton': ['Pancit canton', 'Pork kasim', 'Shrimp', 'Chicken breast fillet', 'Cabbage', 'Carrots', 'Snow peas', 'Soy sauce', 'Oyster sauce', 'Chicken broth cubes', 'Garlic', 'White onion', 'Cooking oil', 'Calamansi'],
  'Bam-i (Canton & Sotanghon Mix)': ['Pancit canton', 'Sotanghon', 'Pork kasim', 'Chicken breast fillet', 'Shrimp', 'Chinese sausage (chorizo de bilao)', 'Cabbage', 'Carrots', 'Wood ear mushrooms', 'Soy sauce', 'Chicken broth cubes', 'Garlic', 'White onion', 'Cooking oil'],
  'Sotanghon Guisado': ['Sotanghon', 'Chicken breast fillet', 'Cabbage', 'Carrots', 'Wood ear mushrooms', 'Annatto (atsuete) powder', 'Soy sauce', 'Fish sauce', 'Chicken broth cubes', 'Garlic', 'White onion', 'Spring onion'],
  'Baked Macaroni': ['Macaroni (elbow)', 'Ground beef', 'Hotdog', 'Tomato sauce', 'Tomato paste', 'Condensed milk', 'Cheese', 'Butter', 'All-purpose flour', 'Fresh milk', 'Garlic', 'White onion', 'Salt', 'Black pepper'],
};

module.exports = { NEW_ITEMS, RECIPES };
