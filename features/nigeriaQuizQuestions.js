// Nigeria quiz question bank for Alphabolt Bot.
// cat: "political" (10), "food" (10), "cultural" (10), "random" (20)
// a: accepted answers (normalised before comparing: lowercase, no accents/punctuation)

const QUESTIONS = [
  // ---------- POLITICAL (10) ----------
  { cat: "political", q: "Who was Nigeria's first President?", a: ["nnamdi azikiwe", "azikiwe", "ziks"] },
  { cat: "political", q: "Who was Nigeria's first military Head of State?", a: ["johnson aguiyi ironsi", "aguiyi ironsi", "ironsi"] },
  { cat: "political", q: "In what year did Nigeria gain independence from Britain?", a: ["1960"] },
  { cat: "political", q: "Who became President when Nigeria returned to democracy in 1999?", a: ["olusegun obasanjo", "obasanjo"] },
  { cat: "political", q: "How many states does Nigeria have?", a: ["36", "thirty six"] },
  { cat: "political", q: "Who was the first female Speaker of the House of Representatives?", a: ["patricia etteh", "etteh"] },
  { cat: "political", q: "Who was Nigeria's first Prime Minister?", a: ["abubakar tafawa balewa", "tafawa balewa", "balewa"] },
  { cat: "political", q: "Who was Head of State during the Nigerian Civil War (Biafra)?", a: ["yakubu gowon", "gowon"] },
  { cat: "political", q: "In what year did Nigeria become a republic?", a: ["1963"] },
  { cat: "political", q: "Who was Nigeria's longest-serving military ruler?", a: ["yakubu gowon", "gowon"] },

  // ---------- FOOD (10) ----------
  { cat: "food", q: "Which soup is made from melon seeds?", a: ["egusi", "egusi soup"] },
  { cat: "food", q: "Banga soup (Ofe Akwu) is made from what?", a: ["palm nuts", "palm nut", "palm fruit"] },
  { cat: "food", q: "Tuwo Shinkafa is made from which grain?", a: ["rice"] },
  { cat: "food", q: "Afang soup comes from which people?", a: ["efik", "ibibio", "efik and ibibio", "cross river", "akwa ibom"] },
  { cat: "food", q: "What is the main ingredient in Moi Moi?", a: ["beans", "black eyed peas", "black-eyed peas", "cowpea"] },
  { cat: "food", q: "Suya is most commonly made from which meat?", a: ["beef", "cow meat", "ram"] },
  { cat: "food", q: "Efo Riro is a vegetable soup from which tribe?", a: ["yoruba"] },
  { cat: "food", q: "Akara is made from what?", a: ["beans", "black eyed peas", "black-eyed peas"] },
  { cat: "food", q: "Which Nigerian dish is rice cooked in a tomato and pepper stew?", a: ["jollof rice", "jollof"] },
  { cat: "food", q: "Gbegiri soup is made from what?", a: ["beans"] },

  // ---------- CULTURAL (10) ----------
  { cat: "cultural", q: "The Durbar festival is celebrated mainly in which part of Nigeria?", a: ["north", "northern nigeria", "hausa", "northern"] },
  { cat: "cultural", q: "Which tribe celebrates the New Yam festival?", a: ["igbo"] },
  { cat: "cultural", q: "What is the Yoruba talking drum called?", a: ["gangan", "dundun", "talking drum"] },
  { cat: "cultural", q: "The Eyo festival is held in which city?", a: ["lagos"] },
  { cat: "cultural", q: "What does \"Sannu\" mean in Hausa?", a: ["hello", "hi", "greetings"] },
  { cat: "cultural", q: "The famous Benin bronzes were made by which people?", a: ["edo", "bini", "benin"] },
  { cat: "cultural", q: "What is the Igbo traditional wedding ceremony called?", a: ["igba nkwu", "igbankwu"] },
  { cat: "cultural", q: "Which Yoruba deity is the god of thunder and lightning?", a: ["sango", "shango"] },
  { cat: "cultural", q: "The Argungu Fishing Festival is held in which state?", a: ["kebbi"] },
  { cat: "cultural", q: "Which Igbo masquerade festival features ancestral spirits?", a: ["mmanwu", "mmanwu festival"] },

  // ---------- RANDOM (20) ----------
  { cat: "random", q: "What is the longest river in Nigeria?", a: ["niger", "river niger"] },
  { cat: "random", q: "What is the highest point in Nigeria?", a: ["chappal waddi"] },
  { cat: "random", q: "What is Nigeria's currency called?", a: ["naira"] },
  { cat: "random", q: "Which Nigerian city has the largest population?", a: ["lagos"] },
  { cat: "random", q: "Who was the first Nigerian to win the Nobel Prize in Literature?", a: ["wole soyinka", "soyinka"] },
  { cat: "random", q: "In what year did Nigeria win its first AFCON title?", a: ["1980"] },
  { cat: "random", q: "In what year did the Super Eagles first play at a World Cup?", a: ["1994"] },
  { cat: "random", q: "Which city is called the \"Centre of Excellence\"?", a: ["lagos"] },
  { cat: "random", q: "Aso Rock is located in which city?", a: ["abuja"] },
  { cat: "random", q: "How many geopolitical zones does Nigeria have?", a: ["6", "six"] },
  { cat: "random", q: "Which state is called the \"Food Basket of the Nation\"?", a: ["benue"] },
  { cat: "random", q: "What was Nigeria's first university?", a: ["university of ibadan", "ibadan"] },
  { cat: "random", q: "Who wrote the novel \"Things Fall Apart\"?", a: ["chinua achebe", "achebe"] },
  { cat: "random", q: "In what year did Abuja officially become Nigeria's capital?", a: ["1991"] },
  { cat: "random", q: "Who pioneered Afrobeat music?", a: ["fela kuti", "fela anikulapo kuti", "fela"] },
  { cat: "random", q: "Who won Nigeria's first individual Olympic gold medal?", a: ["chioma ajunwa", "ajunwa"] },
  { cat: "random", q: "The Kainji Dam is built on which river?", a: ["niger", "river niger"] },
  { cat: "random", q: "Which state has the most local government areas in Nigeria?", a: ["kano"] },
  { cat: "random", q: "Who was the first Nigerian woman to drive a car?", a: ["funmilayo ransome kuti", "funmilayo ransome-kuti", "ransome kuti"] },
  { cat: "random", q: "What is Nigeria's international phone dialling code?", a: ["234", "+234"] },
];

export default QUESTIONS;
