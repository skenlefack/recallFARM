// Preload des scripts de DEVELOPPEMENT LOCAL (npm run start:dev, seed, migration:*, simulate:iot, openapi) : declare explicitement
// NODE_ENV=development. NODE_ENV absent est traite comme la PRODUCTION par l'API (securite par defaut, src/common/env.ts) ; les scripts
// de production (`npm start`, `seed:prod`, `migration:run:prod`, conteneur) ne chargent pas ce fichier et posent NODE_ENV eux-memes.
// Sans dependance (pas de cross-env) : fonctionne sous Windows, macOS et Linux. N'ecrase pas un NODE_ENV deja defini.
'use strict';
if (process.env.NODE_ENV === undefined) process.env.NODE_ENV = 'development';
