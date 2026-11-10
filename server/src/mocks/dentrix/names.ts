/**
 * Invented first and last names for the mock Dentrix patients. They are made up (some sound English, some
 * Spanish, a few Persian) so no combination points at a real or well-known person. Plain ASCII, one word each,
 * so they fold cleanly into `first.last<n>@example.com`.
 */
export const FIRST_NAMES: readonly string[] = [
  // English-sounding
  'Alverna', 'Brenlin', 'Corvane', 'Dellara', 'Edrick', 'Fenwyn', 'Garland', 'Hollis', 'Ivanna', 'Jessamine',
  'Kellan', 'Lorelle', 'Maddox', 'Nerissa', 'Oswin', 'Perrin', 'Quillan', 'Rowena', 'Sutton', 'Tamsin',
  'Ulric', 'Vesper', 'Wilder', 'Xanthe', 'Yarrow', 'Zephra', 'Arlen', 'Briony', 'Callum', 'Darcel',
  'Elowen', 'Finnley', 'Gwenna', 'Harlan', 'Isolde', 'Jarrett', 'Kestrel', 'Lysander', 'Merrin', 'Noelle',
  'Orrin', 'Pippa', 'Quinlan', 'Rhiannon', 'Saffron', 'Tobin', 'Una', 'Valen', 'Wrenna', 'Yorick',
  // Spanish-sounding
  'Alondra', 'Berenice', 'Camilo', 'Dalila', 'Emiliano', 'Fabiola', 'Gaspar', 'Helena', 'Ignacia', 'Joaquin',
  'Karina', 'Leandro', 'Marisela', 'Nicanor', 'Olimpia', 'Patricio', 'Rafaela', 'Santiago', 'Teodora', 'Ulises',
  'Valentina', 'Wenceslao', 'Ximena', 'Yolanda', 'Zacarias', 'Aurelio', 'Belisa', 'Cristobal', 'Dorotea', 'Evaristo',
  'Felicia', 'Gonzalo', 'Herminia', 'Isidro', 'Jacinta', 'Lazaro', 'Matilde', 'Nestor', 'Ofelia', 'Prudencio',
  'Reina', 'Silvestre', 'Tomasa', 'Valerio', 'Lucero', 'Amado', 'Brisa', 'Candelo', 'Delfina', 'Eusebio',
  // Persian-sounding
  'Arman', 'Bahar', 'Cyrus', 'Dariush', 'Elnaz', 'Farhad', 'Golnar', 'Hamed', 'Ilnaz', 'Jamshid',
  'Kiana', 'Lale', 'Mehran', 'Nasrin', 'Omid', 'Parisa', 'Roxan', 'Siamak', 'Taraneh', 'Vahid',
  // Mixed, uncommon
  'Anselm', 'Bettina', 'Cormac', 'Delphine', 'Emrys', 'Fidelia', 'Gideon', 'Harriet', 'Idris', 'Juniper',
  'Kasimir', 'Linnea', 'Magnus', 'Nadine', 'Octavia', 'Percival', 'Rosalind', 'Stellan', 'Thaddeus', 'Ursula',
  'Vivienne', 'Winslow', 'Yvette', 'Zeno', 'Aldous', 'Beatrix', 'Casimir', 'Dagny', 'Everett', 'Philippa',
];

export const LAST_NAMES: readonly string[] = [
  // English-sounding
  'Ashgrove', 'Bellwether', 'Carrowby', 'Dunmere', 'Eastlund', 'Fairbourne', 'Gladwell', 'Hartigan', 'Ironsides', 'Jessup',
  'Kirkbride', 'Lanthorne', 'Merriweather', 'Northcott', 'Oakhaven', 'Pennyfold', 'Quarles', 'Ravenscroft', 'Stillwater', 'Thornbury',
  'Underhill', 'Vanterpool', 'Wexcombe', 'Yardley', 'Aldershaw', 'Brackenridge', 'Cobbleton', 'Dewhurst', 'Elmswick', 'Fenimore',
  'Garrowby', 'Hollowell', 'Inglewood', 'Kettering', 'Lockridge', 'Marlowe', 'Nettleby', 'Ormsby', 'Pickford', 'Redfern',
  'Sandhurst', 'Tillotson', 'Upperton', 'Whitlock', 'Wrenfield', 'Applegarth', 'Bramwell', 'Cheswick', 'Dalrymple', 'Everidge',
  // Spanish-sounding
  'Altamirano', 'Barrientos', 'Cardenas', 'Delgadillo', 'Escalante', 'Fuentealba', 'Galvez', 'Hinojosa', 'Iglesario', 'Jaramillo',
  'Kalinda', 'Lizarraga', 'Maldonera', 'Navarrete', 'Olivarez', 'Peralta', 'Quintanar', 'Renteral', 'Saldivar', 'Tamayo',
  'Urbieta', 'Valdivia', 'Villanueva', 'Yepes', 'Zamudio', 'Arrieta', 'Bustillos', 'Carvajal', 'Duenas', 'Echeverri',
  'Figueroa', 'Garibay', 'Huerta', 'Ibarguen', 'Lascurain', 'Mondragon', 'Narvaez', 'Ordonez', 'Pedraza', 'Reyero',
  'Solorio', 'Trevizo', 'Uribarri', 'Vallejano', 'Zaragoza', 'Almanza', 'Berumen', 'Casillas', 'Dominguera', 'Elizondo',
  // Persian-sounding
  'Afsharian', 'Bakhtiarvand', 'Dehnavi', 'Eskandarian', 'Farzaneh', 'Ghaderi', 'Hashemian', 'Jahanbin', 'Kermani', 'Lotfian',
  'Mirzaei', 'Naderian', 'Pourmand', 'Rahbari', 'Sabetian', 'Tehrani', 'Valizadeh', 'Yazdani', 'Zandieh', 'Amirkhani',
  // Mixed, uncommon
  'Abernathy', 'Blackthorne', 'Crowhurst', 'Duvernay', 'Eisenhart', 'Falconer', 'Grimsby', 'Halvorsen', 'Ingram', 'Jorgenson',
  'Kowalczyk', 'Lindqvist', 'Moravec', 'Novotny', 'Oyelaran', 'Petrovsky', 'Rasmussen', 'Svoboda', 'Tanaka', 'Vukovic',
];
