# Demos MIDI (`.mid`) de LumiKeys

Coloca tus archivos `.mid` reales dentro de esta carpeta (`public/demos/`) y regístralos en [`manifest.json`](./manifest.json).

## Formato de `manifest.json`

```json
{
  "songs": [
    {
      "id": "chopin-nocturne-op9-2",
      "title": "Nocturne Op. 9 No. 2",
      "composer": "Frédéric Chopin",
      "file": "chopin-nocturne-op9-2.mid"
    },
    {
      "id": "debussy-clair-de-lune",
      "title": "Clair de Lune",
      "composer": "Claude Debussy",
      "file": "debussy-clair-de-lune.mid"
    }
  ]
}
```

## Notas

- Las rutas se resuelven automáticamente con `import.meta.env.BASE_URL`, por lo que funcionan igual en `localhost` y en GitHub Pages (`/lumikeys/`).
- Todos los `.mid` se procesan con el pipeline existente de `@tonejs/midi` (separación de manos y descarte de percusión en canal 10).
- Cuando `songs` está vacío, la pestaña **Demos** muestra automáticamente las piezas integradas de respaldo; cuando añades `.mid` reales, aparecen primero en la lista.
