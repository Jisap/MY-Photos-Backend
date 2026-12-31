import express from "express"
import cors from "cors"
import "dotenv/config"
import connectDB from "./config/db.js"
import authRouter from "./routes/authRoutes.js"
import mediaRouter from "./routes/mediaRoutes.js"
import albumRouter from "./routes/albumRoutes.js"



const app = express()

// MIDDLEWARE
app.use(cors())
app.use(express.json({ limit: "50mb" }))

// API Routes
app.get("/", (_req, res) => res.send("Server is Live"))
app.use("/api/auth", authRouter);
app.use("/api/media", mediaRouter);
app.use("/api/albums", albumRouter);

app.use((error, _req, res, _next) => {
    console.error(error)
    res.status(error.status || 500).json({ message: error.message || "Internal Server Error!" })
})

const port = process.env.PORT || 3000

const startServer = async () => {
    try {
        await connectDB()
        app.listen(port, () => console.log(`Server is running at http:localhost:${port}`))
    } catch (error) {
        console.error("Failed to start server:", error.message)
        process.exit(1)
    }
}

startServer()