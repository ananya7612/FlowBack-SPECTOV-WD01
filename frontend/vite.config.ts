
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const backendOrigin = process.env.VITE_BACKEND_ORIGIN || 'http://localhost:8080'

export default defineConfig({
    plugins: [react(), tailwindcss()],
    build: {
        rolldownOptions: {
            output: {
                codeSplitting: {
                    minSize: 20_000,
                    groups: [
                        {
                            name: 'react-vendor',
                            test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)/,
                        },
                        {
                            name: 'charts-vendor',
                            test: /node_modules[\\/](recharts|d3-|victory-vendor|decimal\.js-light|recharts-scale)/,
                        },
                        {
                            name: 'icons-vendor',
                            test: /node_modules[\\/]lucide-react/,
                        },
                    ],
                },
            },
        },
    },
    server: {
        proxy: {
            '/api': {
                target: backendOrigin,
                changeOrigin: true,
            },
        },
    },
})
