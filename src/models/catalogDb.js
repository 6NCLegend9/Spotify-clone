import mongoose from "mongoose";

// Optional CATALOG_DB_NAME: the catalog collections (songs, artists, lists, misses) come from that
// database, so previews read the production catalog while accounts, libraries and song requests stay
// in DB_NAME. It shares dbConnect's connection; unset, the catalog lives in DB_NAME like everything else.
const name = (process.env.CATALOG_DB_NAME || "").trim();

export default name ? mongoose.connection.useDb(name, { useCache: true }) : mongoose;
