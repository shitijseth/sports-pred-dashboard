import axios, { type AxiosInstance } from 'axios'

export class ESPNApiClient {
  private axiosInstance: AxiosInstance

  constructor() {
    this.axiosInstance = axios.create({
      baseURL: 'https://site.api.espn.com/apis/site/v2/sports',
      timeout: 30000
    })
  }

  async getScoreboard(sportPath: string, date: string): Promise<any> {
    try {
      const response = await this.axiosInstance.get(
        `/${sportPath}/scoreboard?dates=${date}`
      )
      return response.data
    } catch (error) {
      console.error(`Error fetching scoreboard for ${sportPath}:`, error)
      throw error
    }
  }

  async getGameSummary(sportPath: string, gameId: string): Promise<any> {
    try {
      const response = await this.axiosInstance.get(
        `/${sportPath}/summary?event=${gameId}`
      )
      return response.data
    } catch (error) {
      console.error(`Error fetching game summary for ${sportPath}:`, error)
      throw error
    }
  }

  formatDate(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}${month}${day}`
  }
}
