// Show the upload wallet's address, balance and the current gas price.
//   npm run balance
import { formatEther } from 'viem'
import { account, publicClient } from '../src/lib/env.js'

const pub = publicClient()
const addr = account().address
const [bal, gasPrice] = await Promise.all([pub.getBalance({ address: addr }), pub.getGasPrice()])
console.log(`address  ${addr}`)
console.log(`balance  ${formatEther(bal)} ETH`)
console.log(`gasPrice ${Number(gasPrice) / 1e9} gwei`)
